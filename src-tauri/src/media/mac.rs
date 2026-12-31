//! Everything that touches Apple's video frameworks: reading files, grabbing frames, exporting.
#![allow(deprecated)] // The replacements are asynchronous; these calls already run off the main thread.

use super::{Drawn, FPS, How, plan::{self, Shown}};
use crate::store::{Asset, Color, Film, Kind};
use anyhow::{Context, Result, anyhow, bail, ensure};
use block2::RcBlock;
use objc2::{AnyThread, rc::{Retained, autoreleasepool}, runtime::AnyObject};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImageCompressionFactor};
use objc2_av_foundation::*;
use objc2_core_foundation::{CFRetained, CGAffineTransform, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGColorSpace, CGImage, kCGColorSpaceSRGB};
use objc2_core_image::{CIColor, CIContext, CIImage, CIVector, kCIContextWorkingColorSpace, kCIImageApplyOrientationProperty, kCIImageColorSpace};
use objc2_core_video::*;
use objc2_core_media::{CMTime, CMTimeRange, kCMTimeZero};
use objc2_foundation::{NSData, NSDictionary, NSNumber, NSString, NSURL};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    ptr::NonNull,
    sync::{atomic::{AtomicBool, Ordering}, mpsc},
    time::Duration,
};

fn time(seconds: f64) -> CMTime {
    unsafe { CMTime::with_seconds(seconds, 60_000) }
}

fn open(path: &Path) -> Result<Retained<AVURLAsset>> {
    ensure!(path.is_file(), "{} is missing; it may have been moved", path.display());
    let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str().context("the path isn't valid text")?));
    Ok(unsafe { AVURLAsset::URLAssetWithURL_options(&url, None) })
}

fn track(asset: &AVAsset, kind: Option<&'static AVMediaType>) -> Option<Retained<AVAssetTrack>> {
    unsafe { asset.tracksWithMediaType(kind?) }.firstObject()
}

/// The EXIF-style orientation of a track's rotation, which is how Core Image names it.
fn orientation(t: CGAffineTransform) -> i32 {
    match (t.a.round() as i32, t.b.round() as i32, t.c.round() as i32, t.d.round() as i32) {
        (0, 1, -1, 0) => 6,
        (-1, 0, 0, -1) => 3,
        (0, -1, 1, 0) => 8,
        _ => 1,
    }
}

pub fn probe(path: &Path) -> Result<Asset> {
    let mut found = super::blank(path)?;
    if found.kind == Kind::Image {
        // A design can use one that Core Image can't open, so that isn't a mistake.
        if let Some(image) = picture(&found.path) { let size = unsafe { image.extent().size }; (found.width, found.height) = (size.width.round() as u32, size.height.round() as u32); }
        return Ok(found);
    }
    if found.kind != Kind::Audio && found.kind != Kind::Video { return Ok(found); }
    let asset = open(&found.path)?;
    found.duration = unsafe { asset.duration().seconds() };
    ensure!(found.duration.is_finite() && found.duration > 0.0, "macOS can't read {}", found.name);
    if found.kind == Kind::Video {
        let track = unsafe { track(&asset, AVMediaTypeVideo) }.with_context(|| format!("macOS can't play the video in {}", found.name))?;
        let (size, turn) = unsafe { (track.naturalSize(), orientation(track.preferredTransform())) };
        let (w, h) = if turn >= 5 { (size.height, size.width) } else { (size.width, size.height) };
        (found.width, found.height) = (w.round() as u32, h.round() as u32);
        found.fps = unsafe { track.nominalFrameRate() } as f64;
    }
    Ok(found)
}

fn grab(path: &Path, at: f64, max: f64, exact: bool) -> Result<Retained<CGImage>> {
    let asset = open(path)?;
    unsafe {
        let maker = AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset);
        maker.setAppliesPreferredTrackTransform(true);
        maker.setMaximumSize(CGSize::new(max, max));
        let slack = if exact { kCMTimeZero } else { time(0.5) };
        maker.setRequestedTimeToleranceBefore(slack);
        maker.setRequestedTimeToleranceAfter(slack);
        // The very end of a file has no frame of its own.
        let last = (asset.duration().seconds() - 0.05).max(0.0);
        maker.copyCGImageAtTime_actualTime_error(time(at.clamp(0.0, last)), std::ptr::null_mut())
            .map_err(|e| anyhow!("can't read a frame at {at:.2}: {}", e.localizedDescription())).map(Into::into)
    }
}

fn compress(image: &CGImage, kind: NSBitmapImageFileType) -> Result<Vec<u8>> {
    let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), image);
    let quality = NSNumber::new_f64(0.8);
    let options = NSDictionary::<NSString, AnyObject>::from_slices(&[unsafe { NSImageCompressionFactor }], &[quality.as_ref()]);
    Ok(unsafe { rep.representationUsingType_properties(kind, &options) }.context("can't encode the image")?.to_vec())
}

pub fn png(image: &CGImage) -> Result<Vec<u8>> { compress(image, NSBitmapImageFileType::PNG) }

/// One frame of a source file, as a JPEG no larger than `max` on its longer side.
pub fn frame(path: &Path, at: f64, max: f64, exact: bool) -> Result<Vec<u8>> {
    compress(&*grab(path, at, max, exact)?, NSBitmapImageFileType::JPEG)
}

fn picture(path: &Path) -> Option<Retained<CIImage>> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?));
    // Phones store photos on their side and say which way is up.
    let options = NSDictionary::<NSString, AnyObject>::from_slices(&[unsafe { kCIImageApplyOrientationProperty }], &[NSNumber::new_bool(true).as_ref()]);
    unsafe { CIImage::imageWithContentsOfURL_options(&url, Some(&options)) }
}

type Picture = Retained<CIImage>;

/// Colours are used as they are stored, as browsers and other editors do. macOS would otherwise make video lighter
/// each time it is read or written.
fn srgb() -> CFRetained<CGColorSpace> { CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB })).expect("macOS has sRGB") }

/// Mixes colours as browsers do, not as light does, so exports look like the preview.
fn context() -> Retained<CIContext> {
    let space = srgb();
    let space: &AnyObject = (*space).as_ref();
    unsafe { CIContext::contextWithOptions(Some(&NSDictionary::from_slices(&[kCIContextWorkingColorSpace], &[space]))) }
}

/// Put a picture in a place given from the top left.
fn put(image: &CIImage, [x, y, w, h]: [f64; 4], height: f64) -> Picture {
    unsafe {
        let e = image.extent();
        let (sx, sy) = (w / e.size.width, h / e.size.height);
        // Core Image counts from the bottom.
        image.imageByApplyingTransform(CGAffineTransform { a: sx, b: 0.0, c: 0.0, d: sy, tx: x - e.origin.x * sx, ty: height - y - h - e.origin.y * sy })
    }
}

fn filtered(image: &CIImage, name: &str, settings: &[(&str, &AnyObject)]) -> Picture {
    let keys: Vec<_> = settings.iter().map(|(k, _)| NSString::from_str(k)).collect();
    let keys: Vec<&NSString> = keys.iter().map(|k| &**k).collect();
    let values: Vec<&AnyObject> = settings.iter().map(|(_, v)| *v).collect();
    unsafe { image.imageByApplyingFilter_withInputParameters(&NSString::from_str(name), &NSDictionary::from_slices(&keys, &values)) }
}

/// Tables of colours are large and the same for every frame.
#[derive(Default)]
struct Tables(Vec<(Color, Retained<NSData>)>);
impl Tables {
    fn grade(&mut self, image: &CIImage, color: &Color) -> Picture {
        if !self.0.iter().any(|t| t.0 == *color) {
            let bytes: Vec<u8> = plan::table(color).iter().flat_map(|[r, g, b]| [*r, *g, *b, 1.0]).flat_map(f32::to_le_bytes).collect();
            self.0.push((*color, NSData::with_bytes(&bytes)));
        }
        let data = &self.0.iter().find(|t| t.0 == *color).unwrap().1;
        let space = srgb();
        filtered(image, "CIColorCubeWithColorSpace", &[("inputCubeDimension", &NSNumber::new_i32(33)), ("inputCubeData", data), ("inputColorSpace", (*space).as_ref())])
    }
}

/// Draw everything on black, then the designs on top.
fn compose(shown: &[(Shown, Picture)], designs: &[Picture], width: f64, height: f64, tables: &mut Tables) -> Picture {
    unsafe {
        let full = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(width, height));
        let mut out = CIImage::imageWithColor(&CIColor::colorWithRed_green_blue(0.0, 0.0, 0.0)).imageByCroppingToRect(full);
        for (s, image) in shown {
            // Without this, scaled edges let a little of what is behind through.
            let extent = image.extent();
            let mut one = put(&image.imageByClampingToExtent().imageByCroppingToRect(CGRect::new(CGPoint::new(extent.origin.x - 2.0, extent.origin.y - 2.0), CGSize::new(extent.size.width + 4.0, extent.size.height + 4.0))),
                { let [x, y, w, h] = s.place; let (dx, dy) = (2.0 * w / extent.size.width, 2.0 * h / extent.size.height); [x - dx, y - dy, w + 2.0 * dx, h + 2.0 * dy] }, height);
            let [x, y, w, h] = s.place;
            let [wx, wy, ww, wh] = s.within;
            let (left, top, right, bottom) = (x.max(wx), y.max(wy), (x + w).min(wx + ww), (y + h).min(wy + wh));
            if s.opacity <= 0.0 { continue }
            one = one.imageByCroppingToRect(CGRect::new(CGPoint::new(left, height - bottom), CGSize::new((right - left).max(0.0), (bottom - top).max(0.0))));
            if let Some(color) = &s.color { one = tables.grade(&one, color); }
            if s.backed { one = one.imageByCompositingOverImage(&CIImage::imageWithColor(&CIColor::colorWithRed_green_blue(0.0, 0.0, 0.0)).imageByCroppingToRect(full)); }
            if s.opacity < 1.0 { one = filtered(&one, "CIColorMatrix", &[("inputAVector", &CIVector::vectorWithX_Y_Z_W(0.0, 0.0, 0.0, s.opacity))]); }
            out = one.imageByCompositingOverImage(&out);
        }
        for design in designs { out = put(design, [0.0, 0.0, width, height], height).imageByCompositingOverImage(&out); }
        out.imageByCroppingToRect(full)
    }
}

fn file_of<'a>(assets: &'a [Asset], id: &str) -> Result<&'a Asset> { assets.iter().find(|a| a.id == id).context("a file is not in the library") }

/// One finished frame of the film, as a JPEG 1280 pixels long at most.
pub fn film_frame(film: &Film, assets: &[Asset], at: f64, designs: &[PathBuf]) -> Result<Vec<u8>> {
    let scale = 1280.0 / film.width.max(film.height) as f64;
    let (width, height) = ((film.width as f64 * scale).round(), (film.height as f64 * scale).round());
    let mut all = vec![];
    for s in plan::shown(film, assets, at, width, height) {
        let asset = file_of(assets, &s.asset)?;
        let image = if asset.kind == Kind::Image { picture(&asset.path).with_context(|| format!("can't open {}", asset.name))? }
            else { Reel::open(asset, s.at)?.at(s.at)?.with_context(|| format!("{} has no picture there", asset.name))? };
        all.push((s, image));
    }
    let designs: Vec<_> = designs.iter().filter_map(|p| picture(p)).collect();
    unsafe {
        let out = compose(&all, &designs, width, height, &mut Tables::default());
        let done = context().createCGImage_fromRect(&out, out.extent()).context("can't draw the frame")?;
        compress(&*done, NSBitmapImageFileType::JPEG)
    }
}

/// Reads a video's frames in order, the right way up and in ordinary colours.
struct Reel { reader: Retained<AVAssetReader>, output: Retained<AVAssetReaderOutput>, now: Option<Picture>, next: Option<(f64, Picture)>, name: String }
impl Reel {
    /// The picture can end before the sound does, so step back until there is one.
    fn open(source: &Asset, from: f64) -> Result<Self> {
        for early in [0.1, 0.7] { let reel = Self::begin(source, from - early)?; if reel.next.is_some() { return Ok(reel); } }
        Self::begin(source, from - 5.0)
    }
    fn begin(source: &Asset, from: f64) -> Result<Self> {
        let asset = open(&source.path)?;
        let trouble = |e: Retained<objc2_foundation::NSError>| anyhow!("{}: {}", source.name, e.localizedDescription());
        unsafe {
            let tracks = asset.tracksWithMediaType(AVMediaTypeVideo.unwrap());
            ensure!(!tracks.is_empty(), "{} has no video", source.name);
            let look = AVMutableVideoComposition::videoCompositionWithPropertiesOfAsset(&asset);
            // Phones film in colours that most screens and players can't show.
            look.setColorPrimaries(AVVideoColorPrimaries_ITU_R_709_2);
            look.setColorTransferFunction(AVVideoTransferFunction_ITU_R_709_2);
            look.setColorYCbCrMatrix(AVVideoYCbCrMatrix_ITU_R_709_2);
            let output = AVAssetReaderVideoCompositionOutput::assetReaderVideoCompositionOutputWithVideoTracks_videoSettings(&tracks, Some(&pixels(None)));
            output.setVideoComposition(Some(&look));
            output.setAlwaysCopiesSampleData(false);
            let reader = AVAssetReader::assetReaderWithAsset_error(&asset).map_err(trouble)?;
            let from = from.max(0.0);
            reader.setTimeRange(CMTimeRange::new(time(from), time((asset.duration().seconds() - from).max(0.01))));
            reader.addOutput(&output);
            ensure!(reader.startReading(), "{}: {}", source.name, reader.error().map_or("can't be read".into(), |e| e.localizedDescription().to_string()));
            let mut reel = Self { reader, output: output.into_super(), now: None, next: None, name: source.name.clone() };
            reel.next = reel.read()?;
            Ok(reel)
        }
    }
    fn read(&self) -> Result<Option<(f64, Picture)>> {
        unsafe {
            while let Some(sample) = self.output.copyNextSampleBuffer() {
                if let Some(image) = sample.image_buffer() { return Ok(Some((sample.presentation_time_stamp().seconds(), CIImage::imageWithCVImageBuffer_options(&image, Some(&NSDictionary::from_slices(&[kCIImageColorSpace], &[(*srgb()).as_ref()])))))); }
            }
            ensure!(self.reader.status() != AVAssetReaderStatus::Failed, "{}: {}", self.name, self.reader.error().map_or("stopped being readable".into(), |e| e.localizedDescription().to_string()));
            Ok(None)
        }
    }
    /// The frame on show at a time. Times only go forward, and the last frame stays.
    fn at(&mut self, at: f64) -> Result<Option<Picture>> {
        while self.next.as_ref().is_some_and(|n| n.0 <= at + 0.002) { self.now = self.next.take().map(|n| n.1); self.next = self.read()?; }
        Ok(self.now.clone().or_else(|| self.next.as_ref().map(|n| n.1.clone())))
    }
}
impl Drop for Reel { fn drop(&mut self) { unsafe { self.reader.cancelReading() } } }

type Settings = Retained<NSDictionary<NSString, AnyObject>>;
fn settings(list: &[(&str, &AnyObject)]) -> Settings {
    let keys: Vec<_> = list.iter().map(|(k, _)| NSString::from_str(k)).collect();
    NSDictionary::from_slices(&keys.iter().map(|k| &**k).collect::<Vec<_>>(), &list.iter().map(|(_, v)| *v).collect::<Vec<_>>())
}
fn pixels(size: Option<(u32, u32)>) -> Settings {
    let kind = NSNumber::new_u32(kCVPixelFormatType_32BGRA);
    let (w, h) = size.map_or((NSNumber::new_u32(0), NSNumber::new_u32(0)), |(w, h)| (NSNumber::new_u32(w), NSNumber::new_u32(h)));
    let mut list: Vec<(&str, &AnyObject)> = vec![("PixelFormatType", &kind)];
    if size.is_some() { list.extend::<[(&str, &AnyObject); 2]>([("Width", &w), ("Height", &h)]); }
    settings(&list)
}
/// 48 kHz stereo, 16 bits.
fn sound_settings() -> Settings {
    let n = |v: u32| NSNumber::new_u32(v);
    let b = |v: bool| NSNumber::new_bool(v);
    settings(&[("AVFormatIDKey", &n(u32::from_be_bytes(*b"lpcm"))), ("AVSampleRateKey", &NSNumber::new_f64(48_000.0)), ("AVNumberOfChannelsKey", &n(2)), ("AVLinearPCMBitDepthKey", &n(16)),
        ("AVLinearPCMIsFloatKey", &b(false)), ("AVLinearPCMIsNonInterleaved", &b(false)), ("AVLinearPCMIsBigEndianKey", &b(false))])
}

/// Write a stretch of a file's sound as 48 kHz stereo, 16 bits. Nothing is written if it has none.
pub fn sound(path: &Path, start: f64, seconds: f64, speed: f64, to: &Path) -> Result<()> {
    let asset = open(path)?;
    unsafe {
        let Some(from) = track(&asset, AVMediaTypeAudio) else { return Ok(()) };
        let film = AVMutableComposition::composition();
        let into = film.addMutableTrackWithMediaType_preferredTrackID(AVMediaTypeAudio.unwrap(), 0).context("can't read the sound")?;
        // Sound can start later than the picture, or end sooner. Keep what there is in its place.
        let have = from.timeRange();
        let (first, last) = (have.start.seconds().max(start), (have.start.seconds() + have.duration.seconds()).min(start + seconds * speed));
        if last - first < 0.002 { return Ok(()); }
        into.insertTimeRange_ofTrack_atTime_error(CMTimeRange::new(time(first), time(last - first)), &from, time(first - start)).map_err(|e| anyhow!("{}", e.localizedDescription()))?;
        if speed != 1.0 { into.scaleTimeRange_toDuration(CMTimeRange::new(kCMTimeZero, time(last - start)), time((last - start) / speed)); }
        let tracks = film.tracksWithMediaType(AVMediaTypeAudio.unwrap());
        let output = AVAssetReaderAudioMixOutput::assetReaderAudioMixOutputWithAudioTracks_audioSettings(&tracks.cast_unchecked::<AVAssetTrack>(), Some(&sound_settings()));
        let reader = AVAssetReader::assetReaderWithAsset_error(&film).map_err(|e| anyhow!("{}", e.localizedDescription()))?;
        reader.addOutput(&output);
        let trouble = || anyhow!("{}", reader.error().map_or("the sound can't be read".into(), |e| e.localizedDescription().to_string()));
        ensure!(reader.startReading(), trouble());
        let mut file = std::io::BufWriter::new(std::fs::File::create(to)?);
        while let Some(sample) = output.copyNextSampleBuffer() {
            let Some(data) = sample.data_buffer() else { continue };
            let mut bytes = vec![0_u8; data.data_length()];
            if bytes.is_empty() { continue }
            ensure!(data.copy_data_bytes(0, bytes.len(), NonNull::new(bytes.as_mut_ptr().cast()).unwrap()) == 0, "the sound can't be read");
            std::io::Write::write_all(&mut file, &bytes)?;
        }
        ensure!(reader.status() == AVAssetReaderStatus::Completed, trouble());
        std::io::Write::flush(&mut file)?;
        Ok(())
    }
}

/// See every frame of a video as 64 by 36 pixels (blue, green, red, nothing).
pub fn small(path: &Path, mut see: impl FnMut(f64, &[u8]) -> bool) -> Result<()> {
    let asset = open(path)?;
    unsafe {
        let video = track(&asset, AVMediaTypeVideo).context("it has no picture")?;
        let output = AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&video, Some(&pixels(Some((64, 36)))));
        output.setAlwaysCopiesSampleData(false);
        let reader = AVAssetReader::assetReaderWithAsset_error(&asset).map_err(|e| anyhow!("{}", e.localizedDescription()))?;
        reader.addOutput(&output);
        ensure!(reader.startReading(), "it can't be read");
        while let Some(sample) = output.copyNextSampleBuffer() {
            let at = sample.presentation_time_stamp().seconds();
            let Some(image) = sample.image_buffer() else { continue };
            CVPixelBufferLockBaseAddress(&image, CVPixelBufferLockFlags::ReadOnly);
            let (base, row) = (CVPixelBufferGetBaseAddress(&image).cast::<u8>(), CVPixelBufferGetBytesPerRow(&image));
            let mut bytes = Vec::with_capacity(64 * 36 * 4);
            if !base.is_null() && row >= 64 * 4 && CVPixelBufferGetHeight(&image) >= 36 { for y in 0..36 { bytes.extend_from_slice(std::slice::from_raw_parts(base.add(y * row), 64 * 4)); } }
            CVPixelBufferUnlockBaseAddress(&image, CVPixelBufferLockFlags::ReadOnly);
            if bytes.len() == 64 * 36 * 4 && !see(at, &bytes) { reader.cancelReading(); return Ok(()); }
        }
        ensure!(reader.status() == AVAssetReaderStatus::Completed, "it can't be read to the end");
        Ok(())
    }
}

/// Write the film with its mixed sound. `progress` gets 0 to 1; set `stop` to cancel.
pub fn export(film: &Film, assets: &[Asset], designs: Vec<Drawn>, mixed: &Path, how: &How, to: &Path, stop: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    ensure!(!film.clips.is_empty(), "the film is empty");
    let (width, height) = (how.width as f64, how.height as f64);
    let count = ((film.length() * FPS).round() as usize).max(1);
    let writing = Writing::new(to, how.width, how.height, how.rate(), true)?;
    let voice = writing.voice.as_ref().unwrap();
    let wav = open(mixed)?;
    let (heard, listening) = unsafe {
        let track = track(&wav, AVMediaTypeAudio).context("the mix has no sound")?;
        let output = AVAssetReaderTrackOutput::assetReaderTrackOutputWithTrack_outputSettings(&track, Some(&sound_settings()));
        let reader = AVAssetReader::assetReaderWithAsset_error(&wav).map_err(|e| anyhow!("{}", e.localizedDescription()))?;
        reader.addOutput(&output);
        ensure!(reader.startReading(), "the mix can't be read");
        (output, reader)
    };
    let mut quiet = false;
    // The writer wants sound and picture side by side, and stops taking one until it has the other.
    let mut speak = || -> Result<bool> {
        unsafe {
            while !quiet && voice.isReadyForMoreMediaData() {
                match heard.copyNextSampleBuffer() {
                    Some(sample) => ensure!(voice.appendSampleBuffer(&sample), writing.trouble()),
                    None => { ensure!(listening.status() == AVAssetReaderStatus::Completed, "the mix can't be read"); voice.markAsFinished(); quiet = true; }
                }
            }
        }
        Ok(quiet)
    };
    let (context, mut tables) = (context(), Tables::default());
    let mut reels: HashMap<String, Reel> = HashMap::new();
    let mut stills: HashMap<String, Picture> = HashMap::new();
    let mut last: Option<(PathBuf, Picture)> = None;
    for n in 0..count {
        // Thousands of pictures would otherwise pile up until the end.
        autoreleasepool(|_| -> Result<()> {
            let at = n as f64 / FPS;
            let all = plan::shown(film, assets, at, width, height);
            reels.retain(|of, _| all.iter().any(|s| &s.of == of));
            let mut pictures = vec![];
            for s in all {
                let asset = file_of(assets, &s.asset)?;
                let image = if asset.kind == Kind::Image {
                    match stills.get(&asset.id) { Some(i) => i.clone(), None => { let i = picture(&asset.path).with_context(|| format!("can't open {}", asset.name))?; stills.insert(asset.id.clone(), i.clone()); i } }
                } else {
                    if !reels.contains_key(&s.of) { reels.insert(s.of.clone(), Reel::open(asset, s.at)?); }
                    match reels.get_mut(&s.of).unwrap().at(s.at)? { Some(i) => i, None => continue }
                };
                pictures.push((s, image));
            }
            let mut over = vec![];
            for path in designs.iter().filter_map(|d| d.at(at)) {
                let image = match &last { Some((known, image)) if known == path => image.clone(), _ => picture(path).context("a design's picture is damaged")? };
                last = Some((path.to_path_buf(), image.clone()));
                over.push(image);
            }
            writing.wait(stop, &mut speak)?;
            writing.add(&context, &compose(&pictures, &over, width, height, &mut tables), n)
        })?;
        if n % 10 == 0 { progress(n as f64 / count as f64); }
    }
    unsafe { writing.picture.markAsFinished(); }
    while !speak()? {
        unsafe {
            if stop.load(Ordering::Relaxed) { writing.writer.cancelWriting(); bail!("cancelled"); }
            ensure!(writing.writer.status() == AVAssetWriterStatus::Writing, writing.trouble());
        }
        std::thread::sleep(Duration::from_millis(3));
    }
    writing.end(count)
}

/// An MP4 being written, one frame at a time.
struct Writing { writer: Retained<AVAssetWriter>, picture: Retained<AVAssetWriterInput>, voice: Option<Retained<AVAssetWriterInput>>, feed: Retained<AVAssetWriterInputPixelBufferAdaptor>, width: u32, height: u32, space: CFRetained<CGColorSpace> }
impl Writing {
    fn new(to: &Path, width: u32, height: u32, rate: u32, voice: bool) -> Result<Self> {
        unsafe {
            let url = NSURL::fileURLWithPath(&NSString::from_str(to.to_str().context("the path isn't valid text")?));
            let writer = AVAssetWriter::assetWriterWithURL_fileType_error(&url, AVFileTypeMPEG4.unwrap()).map_err(|e| anyhow!("{}", e.localizedDescription()))?;
            writer.setShouldOptimizeForNetworkUse(true);
            let quality = NSDictionary::<NSString, AnyObject>::from_slices(&[AVVideoAverageBitRateKey.unwrap()], &[NSNumber::new_u32(rate).as_ref()]);
            let colors = NSDictionary::<NSString, AnyObject>::from_slices(&[AVVideoColorPrimariesKey.unwrap(), AVVideoTransferFunctionKey.unwrap(), AVVideoYCbCrMatrixKey.unwrap()],
                &[AVVideoColorPrimaries_ITU_R_709_2.unwrap().as_ref(), AVVideoTransferFunction_ITU_R_709_2.unwrap().as_ref(), AVVideoYCbCrMatrix_ITU_R_709_2.unwrap().as_ref()]);
            let settings = NSDictionary::<NSString, AnyObject>::from_slices(
                &[AVVideoCodecKey.unwrap(), AVVideoWidthKey.unwrap(), AVVideoHeightKey.unwrap(), AVVideoCompressionPropertiesKey.unwrap(), AVVideoColorPropertiesKey.unwrap()],
                &[AVVideoCodecTypeH264.unwrap().as_ref(), NSNumber::new_u32(width).as_ref(), NSNumber::new_u32(height).as_ref(), quality.as_ref(), colors.as_ref()]);
            let picture = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeVideo.unwrap(), Some(&settings));
            let feed = AVAssetWriterInputPixelBufferAdaptor::assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(&picture, None);
            writer.addInput(&picture);
            let voice = voice.then(|| {
                let aac = self::settings(&[("AVFormatIDKey", &NSNumber::new_u32(u32::from_be_bytes(*b"aac "))), ("AVSampleRateKey", &NSNumber::new_f64(48_000.0)), ("AVNumberOfChannelsKey", &NSNumber::new_u32(2)), ("AVEncoderBitRateKey", &NSNumber::new_u32(192_000))]);
                let voice = AVAssetWriterInput::assetWriterInputWithMediaType_outputSettings(AVMediaTypeAudio.unwrap(), Some(&aac));
                writer.addInput(&voice);
                voice
            });
            let new = Self { writer, picture, voice, feed, width, height, space: srgb() };
            ensure!(new.writer.startWriting(), new.trouble());
            new.writer.startSessionAtSourceTime(kCMTimeZero);
            Ok(new)
        }
    }
    fn trouble(&self) -> anyhow::Error { anyhow!("{}", unsafe { self.writer.error() }.map_or("can't write the video".into(), |e| e.localizedDescription().to_string())) }
    fn wait(&self, stop: &AtomicBool, meanwhile: &mut impl FnMut() -> Result<bool>) -> Result<()> {
        loop {
            meanwhile()?;
            unsafe {
                if stop.load(Ordering::Relaxed) { self.writer.cancelWriting(); bail!("cancelled"); }
                ensure!(self.writer.status() == AVAssetWriterStatus::Writing, self.trouble());
                if self.picture.isReadyForMoreMediaData() { return Ok(()); }
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    fn add(&self, context: &CIContext, image: &CIImage, n: usize) -> Result<()> {
        unsafe {
            let mut buffer: *mut CVPixelBuffer = std::ptr::null_mut();
            CVPixelBufferCreate(None, self.width as usize, self.height as usize, kCVPixelFormatType_32BGRA, None, NonNull::from(&mut buffer));
            let buffer = CFRetained::from_raw(NonNull::new(buffer).context("out of memory")?);
            for (key, value) in [(kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2), (kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2), (kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2)] {
                CVBufferSetAttachment(&buffer, key, value, CVAttachmentMode::ShouldPropagate);
            }
            context.render_toCVPixelBuffer_bounds_colorSpace(image, &buffer, CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(self.width as f64, self.height as f64)), Some(&self.space));
            ensure!(self.feed.appendPixelBuffer_withPresentationTime(&buffer, CMTime::new(n as i64, FPS as i32)), self.trouble());
        }
        Ok(())
    }
    fn end(self, frames: usize) -> Result<()> {
        unsafe {
            self.writer.endSessionAtSourceTime(CMTime::new(frames as i64, FPS as i32));
            let (tell, done) = mpsc::channel();
            self.writer.finishWritingWithCompletionHandler(&RcBlock::new(move || { let _ = tell.send(()); }));
            done.recv()?;
            ensure!(self.writer.status() == AVAssetWriterStatus::Completed, self.trouble());
            Ok(())
        }
    }
}

/// Make a silent video from pictures, one per frame.
pub fn encode(frames: &[PathBuf], width: u32, height: u32, to: &Path, stop: &AtomicBool) -> Result<()> {
    let writing = Writing::new(to, width, height, width * height * 8, false)?;
    let (context, mut tables) = (context(), Tables::default());
    let full = [0.0, 0.0, width as f64, height as f64];
    for (n, path) in frames.iter().enumerate() {
        autoreleasepool(|_| {
            writing.wait(stop, &mut || Ok(true))?;
            let image = picture(path).with_context(|| format!("frame {n} is damaged"))?;
            let size = unsafe { image.extent().size };
            let shown = Shown { of: String::new(), asset: String::new(), at: 0.0, place: plan::fit(size.width, size.height, full, true, 1.0, 0.5, 0.5), within: full, opacity: 1.0, backed: true, color: None };
            writing.add(&context, &compose(&[(shown, image)], &[], full[2], full[3], &mut tables), n)
        })?;
    }
    unsafe { writing.picture.markAsFinished(); }
    writing.end(frames.len())
}
