//! Everything that touches Apple's video frameworks: reading files, grabbing frames, exporting.
#![allow(deprecated)] // The replacements are asynchronous; these calls already run off the main thread.

use crate::store::{Asset, Clip, Film, Kind, new_id};
use anyhow::{Context, Result, anyhow, bail, ensure};
use block2::RcBlock;
use objc2::{AnyThread, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImageCompressionFactor};
use objc2_av_foundation::*;
use objc2_core_foundation::{CGAffineTransform, CGPoint, CGRect, CGSize};
use objc2_core_graphics::CGImage;
use objc2_core_image::{CIColor, CIContext, CIImage};
use objc2_core_media::{CMTime, CMTimeRange, kCMTimeZero};
use objc2_foundation::{NSDictionary, NSNumber, NSString, NSURL};
use std::{
    path::{Path, PathBuf},
    ptr::NonNull,
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}, mpsc},
    time::Duration,
};

pub const EXPORT_FPS: f64 = 30.0;

const VIDEO: &[&str] = &["mp4", "mov", "m4v"];
const AUDIO: &[&str] = &["mp3", "m4a", "wav", "aif", "aiff", "aac"];
const IMAGE: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];

pub fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    [(VIDEO, Kind::Video), (AUDIO, Kind::Audio), (IMAGE, Kind::Image)]
        .into_iter().find(|(list, _)| list.contains(&ext.as_str())).map(|(_, kind)| kind)
}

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
    let path = path.canonicalize().with_context(|| format!("can't find {}", path.display()))?;
    let kind = kind_of(&path).with_context(|| format!("{} isn't a video, audio or image file this app can open", path.display()))?;
    let name = path.file_name().and_then(|n| n.to_str()).context("the file name isn't valid text")?.to_string();
    let mut found = Asset { id: new_id("a"), name, path, kind, duration: 0.0, width: 0, height: 0, fps: 0.0, note: String::new(), tags: vec![] };
    if kind == Kind::Image { return Ok(found); }
    let asset = open(&found.path)?;
    found.duration = unsafe { asset.duration().seconds() };
    ensure!(found.duration.is_finite() && found.duration > 0.0, "macOS can't read {}", found.name);
    if kind == Kind::Video {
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

fn encode(image: &CGImage, kind: NSBitmapImageFileType) -> Result<Vec<u8>> {
    let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), image);
    let quality = NSNumber::new_f64(0.8);
    let options = NSDictionary::<NSString, AnyObject>::from_slices(&[unsafe { NSImageCompressionFactor }], &[quality.as_ref()]);
    Ok(unsafe { rep.representationUsingType_properties(kind, &options) }.context("can't encode the image")?.to_vec())
}

pub fn png(image: &CGImage) -> Result<Vec<u8>> { encode(image, NSBitmapImageFileType::PNG) }

/// One frame of a source file, as a JPEG no larger than `max` on its longer side.
pub fn frame(path: &Path, at: f64, max: f64, exact: bool) -> Result<Vec<u8>> {
    encode(&*grab(path, at, max, exact)?, NSBitmapImageFileType::JPEG)
}

/// A design drawn over a stretch of the film: one PNG per frame. Identical frames share a file.
pub struct Drawn {
    pub at: f64,
    pub duration: f64,
    pub frames: Vec<PathBuf>,
}

impl Drawn {
    fn at(&self, time: f64) -> Option<&Path> {
        // Half a frame of slack, because export times are rounded.
        let into = time - self.at + 0.5 / EXPORT_FPS;
        if into < 0.0 || time >= self.at + self.duration - 1e-4 { return None; }
        self.frames.get(((into * EXPORT_FPS) as usize).min(self.frames.len().checked_sub(1)?)).map(PathBuf::as_path)
    }
}

fn picture(path: &Path) -> Option<Retained<CIImage>> {
    let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?));
    unsafe { CIImage::imageWithContentsOfURL(&url) }
}

/// Put a picture in the film's frame, filling it or whole on black, then the designs on top.
fn compose(source: &CIImage, size: CGSize, fill: bool, focus: f64, designs: &[Retained<CIImage>]) -> Retained<CIImage> {
    unsafe {
        let full = CGRect::new(CGPoint::new(0.0, 0.0), size);
        let place = |image: &CIImage, fill: bool, focus: f64| {
            let e = image.extent();
            let (x, y) = (size.width / e.size.width, size.height / e.size.height);
            let s = if fill { x.max(y) } else { x.min(y) };
            let (w, h) = (e.size.width * s, e.size.height * s);
            image.imageByApplyingTransform(CGAffineTransform {
                a: s, b: 0.0, c: 0.0, d: s,
                tx: (size.width - w) * focus - e.origin.x * s,
                // Core Image counts from the bottom.
                ty: (size.height - h) * (1.0 - focus) - e.origin.y * s,
            })
        };
        let black = CIImage::imageWithColor(&CIColor::colorWithRed_green_blue(0.0, 0.0, 0.0)).imageByCroppingToRect(full);
        let mut out = place(source, fill, if fill { focus } else { 0.5 }).imageByCompositingOverImage(&black);
        for design in designs { out = place(design, false, 0.5).imageByCompositingOverImage(&out); }
        out.imageByCroppingToRect(full)
    }
}

/// One finished frame of the film, as a JPEG 1280 pixels long at most.
pub fn film_frame(film: &Film, clip: &Clip, source: &Path, at: f64, designs: &[PathBuf]) -> Result<Vec<u8>> {
    let scale = 1280.0 / film.width.max(film.height) as f64;
    let size = CGSize::new((film.width as f64 * scale).round(), (film.height as f64 * scale).round());
    let image = grab(source, at, 2560.0, true)?;
    let designs: Vec<_> = designs.iter().filter_map(|p| picture(p)).collect();
    unsafe {
        let out = compose(&CIImage::imageWithCGImage(&image), size, clip.fill, clip.focus, &designs);
        let done = CIContext::context().createCGImage_fromRect(&out, out.extent()).context("can't draw the frame")?;
        encode(&*done, NSBitmapImageFileType::JPEG)
    }
}

/// Write the film as H.264 or better and AAC. `progress` gets 0 to 1; set `stop` to cancel.
pub fn export(film: &Film, sources: &[Asset], designs: Vec<Drawn>, to: &Path, stop: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    ensure!(!film.clips.is_empty(), "the film is empty");
    let size = CGSize::new(film.width as f64, film.height as f64);
    unsafe {
        let film_asset = AVMutableComposition::composition();
        let picture_track = film_asset.addMutableTrackWithMediaType_preferredTrackID(AVMediaTypeVideo.unwrap(), 0).context("can't start the video track")?;
        let mut sound_track = None;
        // Where each clip ends, which way its picture is turned, and how it is framed.
        let mut looks: Vec<(f64, i32, bool, f64)> = vec![];
        let mut now = kCMTimeZero;
        for clip in &film.clips {
            let source = sources.iter().find(|a| a.id == clip.asset).context("a clip's file is not in the library")?;
            let asset = open(&source.path)?;
            let range = CMTimeRange::new(time(clip.start), time(clip.length()));
            let video = track(&asset, AVMediaTypeVideo).with_context(|| format!("{} has no video", source.name))?;
            picture_track.insertTimeRange_ofTrack_atTime_error(range, &video, now).map_err(|e| anyhow!("{}: {}", source.name, e.localizedDescription()))?;
            if let Some(audio) = track(&asset, AVMediaTypeAudio) {
                let sound = match &sound_track {
                    Some(t) => t,
                    None => sound_track.insert(film_asset.addMutableTrackWithMediaType_preferredTrackID(AVMediaTypeAudio.unwrap(), 0).context("can't start the sound track")?),
                };
                // Sound can be slightly shorter than the picture; keep what there is.
                let have = audio.timeRange();
                let end = (clip.start + clip.length()).min(have.start.seconds() + have.duration.seconds());
                if end > clip.start {
                    sound.insertTimeRange_ofTrack_atTime_error(CMTimeRange::new(time(clip.start), time(end - clip.start)), &audio, now)
                        .map_err(|e| anyhow!("sound of {}: {}", source.name, e.localizedDescription()))?;
                }
            }
            now = now.add(time(clip.length()));
            looks.push((now.seconds(), orientation(video.preferredTransform()), clip.fill, clip.focus));
        }

        let designs = Arc::new(designs);
        let cache: Mutex<Option<(PathBuf, Retained<CIImage>)>> = Mutex::new(None);
        let draw = RcBlock::new(move |request: NonNull<AVAsynchronousCIImageFilteringRequest>| {
            let request = request.as_ref();
            let at = request.compositionTime().seconds();
            let (_, turn, fill, focus) = *looks.iter().find(|l| at < l.0 - 1e-4).or(looks.last()).expect("a film has clips");
            let source = request.sourceImage().imageByApplyingOrientation(turn);
            let over: Vec<_> = designs.iter().filter_map(|d| d.at(at)).filter_map(|path| {
                let mut cache = cache.lock().unwrap();
                match &*cache {
                    Some((known, image)) if known == path => Some(image.clone()),
                    _ => {
                        let image = picture(path)?;
                        *cache = Some((path.to_path_buf(), image.clone()));
                        Some(image)
                    }
                }
            }).collect();
            request.finishWithImage_context(&compose(&source, size, fill, focus, &over), None);
        });
        let look = AVMutableVideoComposition::videoCompositionWithAsset_applyingCIFiltersWithHandler(&film_asset, &draw);
        look.setRenderSize(size);
        look.setFrameDuration(CMTime::new(1, EXPORT_FPS as i32));

        let session = AVAssetExportSession::exportSessionWithAsset_presetName(&film_asset, AVAssetExportPresetHighestQuality).context("macOS can't export this film")?;
        session.setOutputURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(to.to_str().context("the export path isn't valid text")?))));
        session.setOutputFileType(AVFileTypeMPEG4);
        session.setShouldOptimizeForNetworkUse(true);
        session.setVideoComposition(Some(&look));
        let (tell, done) = mpsc::channel();
        session.exportAsynchronouslyWithCompletionHandler(&RcBlock::new(move || { let _ = tell.send(()); }));
        loop {
            match done.recv_timeout(Duration::from_millis(150)) {
                Ok(()) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if stop.load(Ordering::Relaxed) { session.cancelExport(); }
                    progress(session.progress() as f64);
                }
                Err(_) => bail!("the export stopped without a result"),
            }
        }
        match session.status() {
            AVAssetExportSessionStatus::Completed => Ok(()),
            AVAssetExportSessionStatus::Cancelled => bail!("cancelled"),
            _ => bail!("{}", session.error().map_or("the export failed".into(), |e| e.localizedDescription().to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn make(dir: &Path, name: &str, args: &[&str]) -> Asset {
        let path = dir.join(name);
        let ok = Command::new("ffmpeg").args(["-v", "error", "-y"]).args(args).arg(&path).status().expect("this test needs ffmpeg").success();
        assert!(ok);
        probe(&path).unwrap()
    }

    /// The colour of a point in a film, as on or off for red, green and blue.
    fn pixel_of(film: &Path, at: f64, x: u32, y: u32) -> [u8; 3] {
        let raw = Command::new("ffmpeg").args(["-v", "error", "-ss", &at.to_string(), "-i", film.to_str().unwrap(), "-frames:v", "1",
            "-vf", &format!("crop=2:2:{x}:{y},format=rgb24"), "-f", "rawvideo", "-"]).output().unwrap().stdout;
        [raw[0], raw[1], raw[2]].map(|c| if c > 170 { 1 } else if c < 90 { 0 } else { 9 })
    }

    /// Exports two clips of different sizes, one of them turned like a phone video, with a design
    /// over the join, and looks at the pixels.
    #[test]
    fn exports_the_right_pictures() {
        let dir = std::env::temp_dir().join(new_id("workprint-export-"));
        std::fs::create_dir(&dir).unwrap();
        let red = make(&dir, "red.mp4", &["-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=3", "-f", "lavfi", "-i", "sine=d=3", "-pix_fmt", "yuv420p"]);
        // Stored 480x640 with the top half green, then marked to be shown turned.
        let flat = make(&dir, "flat.mp4", &["-f", "lavfi", "-i", "color=lime:s=640x240:r=30:d=3", "-f", "lavfi", "-i", "color=blue:s=640x240:r=30:d=3", "-filter_complex", "vstack", "-pix_fmt", "yuv420p"]);
        let turned = make(&dir, "turned.mp4", &["-display_rotation", "-90", "-i", flat.path.to_str().unwrap(), "-c", "copy"]);
        assert_eq!((red.width, red.height, turned.width, turned.height), (640, 360, 480, 640));
        let logo = make(&dir, "white.png", &["-f", "lavfi", "-i", "color=white@0:s=1080x1920,format=rgba,drawbox=x=0:y=0:w=1080:h=200:c=white@1:t=fill:replace=1", "-frames:v", "1"]);

        let clip = |a: &Asset, start, end| Clip { id: new_id("c"), asset: a.id.clone(), start, end, fill: false, focus: 0.5 };
        let film = Film { id: "f".into(), name: "f".into(), width: 1080, height: 1920, clips: vec![clip(&red, 1.0, 2.0), clip(&turned, 0.5, 2.0)], overlays: vec![] };
        let to = dir.join("out.mp4");
        let designs = vec![Drawn { at: 0.5, duration: 1.0, frames: vec![logo.path.clone()] }];
        let halves = make(&dir, "halves.mp4", &["-f", "lavfi", "-i", "color=lime:s=320x360:r=30:d=2", "-f", "lavfi", "-i", "color=blue:s=320x360:r=30:d=2", "-filter_complex", "hstack", "-pix_fmt", "yuv420p"]);
        let sources = [red, turned, halves];
        export(&film, &sources, designs, &to, &AtomicBool::new(false), |_| ()).unwrap();

        let out = probe(&to).unwrap();
        assert_eq!((out.width, out.height), (1080, 1920));
        assert!((out.duration - 2.5).abs() < 0.05, "{}", out.duration);
        let pixel = |at, x, y| pixel_of(&to, at, x, y);
        assert_eq!(pixel(0.2, 540, 960), [1, 0, 0]);
        assert_eq!(pixel(0.2, 540, 100), [0, 0, 0]); // letterbox
        assert_eq!(pixel(0.8, 540, 100), [1, 1, 1]); // design, first clip
        assert_eq!(pixel(1.2, 540, 100), [1, 1, 1]); // design, second clip
        assert_eq!(pixel(1.8, 540, 100), [0, 0, 0]); // design has ended
        // Turned clockwise, the stored top (green) is on the right.
        assert_eq!(pixel(1.8, 900, 960), [0, 1, 0]);
        assert_eq!(pixel(1.8, 180, 960), [0, 0, 1]);

        // The same turned clip, filling a wide film: only a band of it fits, and focus chooses which.
        let wide = |focus| {
            let clips = vec![Clip { fill: true, focus, ..film.clips[1].clone() }];
            film_frame(&Film { width: 1920, height: 1080, clips: clips.clone(), ..film.clone() }, &clips[0], &sources[1].path, 1.0, &[]).unwrap()
        };
        assert!(wide(0.0).starts_with(&[0xff, 0xd8]));
        let tall = Film { clips: vec![Clip { fill: true, focus: 1.0, ..clip(&sources[2], 0.0, 1.0) }], ..film.clone() };
        let to = dir.join("fill.mp4");
        export(&tall, &sources, vec![], &to, &AtomicBool::new(false), |_| ()).unwrap();
        assert_eq!(pixel_of(&to, 0.5, 540, 100), [0, 0, 1]); // no bars, and the right side is kept
        let tall = Film { clips: vec![Clip { focus: 0.0, ..tall.clips[0].clone() }], ..tall };
        std::fs::remove_file(&to).unwrap();
        export(&tall, &sources, vec![], &to, &AtomicBool::new(false), |_| ()).unwrap();
        assert_eq!(pixel_of(&to, 0.5, 540, 100), [0, 1, 0]);
        assert!(frame(&to, 99.0, 320.0, true).unwrap().starts_with(&[0xff, 0xd8]));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
