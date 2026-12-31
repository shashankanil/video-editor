//! These run against whichever video backend this computer uses.
use super::*;
use crate::{mix, store::{Clip, Color, Film, Join, JoinKind, Layer, Sound, View}};
use std::{process::Command, sync::atomic::AtomicBool};

fn make(dir: &Path, name: &str, args: &[&str]) -> Asset {
    let path = dir.join(name);
    let ok = Command::new("ffmpeg").args(["-v", "error", "-y"]).args(args).arg(&path).status().expect("this test needs ffmpeg").success();
    assert!(ok);
    probe(&path).unwrap()
}

/// Mix and export, as the app does.
fn write(film: &Film, assets: &[Asset], designs: Vec<Drawn>, to: &Path) {
    let stop = AtomicBool::new(false);
    let (mixed, _) = mix::mix(film, assets, &to.with_extension("sound"), None, &stop).unwrap();
    export(film, assets, designs, &mixed, &How { width: film.width, height: film.height, quality: Quality::High }, to, &stop, |_| ()).unwrap();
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

    let clip = |a: &Asset, start, end| Clip { fill: false, ..Clip::new(&a.id, start, end) };
    let film = Film { id: "f".into(), name: "f".into(), width: 1080, height: 1920, clips: vec![clip(&red, 1.0, 2.0), clip(&turned, 0.5, 2.0)], overlays: vec![], sounds: vec![], layers: vec![] };
    let to = dir.join("out.mp4");
    let designs = vec![Drawn { at: 0.5, duration: 1.0, frames: vec![logo.path.clone()] }];
    let halves = make(&dir, "halves.mp4", &["-f", "lavfi", "-i", "color=lime:s=320x360:r=30:d=2", "-f", "lavfi", "-i", "color=blue:s=320x360:r=30:d=2", "-filter_complex", "hstack", "-pix_fmt", "yuv420p"]);
    let sources = [red, turned, halves];
    write(&film, &sources, designs, &to);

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
        film_frame(&Film { width: 1920, height: 1080, clips, ..film.clone() }, &sources, 0.5, &[]).unwrap()
    };
    assert!(wide(0.0).starts_with(&[0xff, 0xd8]));
    let tall = Film { clips: vec![Clip { fill: true, focus: 1.0, ..clip(&sources[2], 0.0, 1.0) }], ..film.clone() };
    let to = dir.join("fill.mp4");
    write(&tall, &sources, vec![], &to);
    assert_eq!(pixel_of(&to, 0.5, 540, 100), [0, 0, 1]); // no bars, and the right side is kept
    let tall = Film { clips: vec![Clip { focus: 0.0, ..tall.clips[0].clone() }], ..tall };
    std::fs::remove_file(&to).unwrap();
    write(&tall, &sources, vec![], &to);
    assert_eq!(pixel_of(&to, 0.5, 540, 100), [0, 1, 0]);
    assert!(frame(&to, 99.0, 320.0, true).unwrap().starts_with(&[0xff, 0xd8]));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn makes_a_video_from_pictures() {
    let dir = std::env::temp_dir().join(new_id("workprint-encode-"));
    std::fs::create_dir(&dir).unwrap();
    let frames: Vec<_> = ["red", "lime", "blue"].iter().flat_map(|c| {
        let one = make(&dir, &format!("{c}.png"), &["-f", "lavfi", "-i", &format!("color={c}:s=640x360"), "-frames:v", "1"]).path;
        vec![one; 15]
    }).collect();
    let to = dir.join("out.mp4");
    encode(&frames, 640, 360, &to, &AtomicBool::new(false)).unwrap();
    let out = probe(&to).unwrap();
    assert_eq!((out.width, out.height, (out.duration * 30.0).round()), (640, 360, 45.0));
    assert_eq!([0.2, 0.7, 1.2].map(|t| pixel_of(&to, t, 300, 200)), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Every effect at once, held against sums done here. Both backends have to come close to the same numbers.
#[test]
fn effects_look_as_they_should() {
    let dir = std::env::temp_dir().join(new_id("workprint-effects-"));
    std::fs::create_dir(&dir).unwrap();
    let hd = ["-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-qp", "4"];
    let flat = |name: &str, color: &str| make(&dir, name, &[&["-f", "lavfi", "-i", &format!("color={color}:s=1280x720:r=30:d=4,format=gbrp,scale=out_color_matrix=bt709:out_range=tv")][..], &hd].concat());
    let (red, grey) = (flat("a.mp4", "0xc83c28"), flat("b.mp4", "0x5078a0"));
    // Left to right it goes from black to white, so a place in it can be told from its colour.
    let ramp = make(&dir, "ramp.mp4", &[&["-f", "lavfi", "-i", "color=black:s=1280x720:r=30:d=4,format=gbrp,geq=r='X/1279*255':g='X/1279*255':b='X/1279*255',scale=out_color_matrix=bt709:out_range=tv"][..], &hd].concat());
    // Its brightness is its time.
    let time = make(&dir, "time.mp4", &[&["-f", "lavfi", "-i", "color=black:s=1280x720:r=30:d=4,format=gbrp,geq=r='N*2':g='N*2':b='N*2',scale=out_color_matrix=bt709:out_range=tv"][..], &hd].concat());
    let logo = make(&dir, "logo.png", &["-f", "lavfi", "-i", "color=white@0.5:s=200x200,format=rgba", "-frames:v", "1"]);
    assert_eq!((logo.width, logo.height), (200, 200));
    let color = Color { brightness: 1.2, contrast: 1.1, saturation: 0.5, warmth: 0.5 };
    let film = Film { id: "f".into(), name: "f".into(), width: 1280, height: 720, overlays: vec![], sounds: vec![],
        clips: vec![
            Clip::new(&red.id, 0.0, 1.0),
            Clip { join: Some(Join { kind: JoinKind::Dissolve, seconds: 0.5 }), ..Clip::new(&grey.id, 0.0, 1.0) },
            Clip { join: Some(Join { kind: JoinKind::Black, seconds: 0.4 }), color: Some(color), ..Clip::new(&red.id, 1.0, 2.0) },
            Clip { to: Some(View { zoom: 2.0, x: 1.0, y: 0.5 }), ..Clip::new(&ramp.id, 0.0, 1.0) },
            Clip { speed: 2.0, ..Clip::new(&time.id, 1.0, 3.0) },
            Clip { zoom: 4.0, at: Some((0.25, 0.5)), fade_out: 0.4, ..Clip::new(&ramp.id, 0.0, 1.0) },
        ],
        layers: vec![Layer { id: "l".into(), asset: grey.id.clone(), at: 0.0, duration: 0.9, start: 0.0, x: 0.8, y: 0.8, width: 0.25, height: 0.25, opacity: 1.0, fade: 0.0, volume: 0.0 },
            Layer { id: "m".into(), asset: logo.id.clone(), at: 0.2, duration: 0.5, start: 0.0, x: 0.2, y: 0.2, width: 0.1, height: 0.1, opacity: 0.5, fade: 0.0, volume: 0.0 }] };
    let assets = [red, grey, ramp, time, logo];
    let to = dir.join("out.mp4");
    write(&film, &assets, vec![], &to);
    let out = probe(&to).unwrap();
    assert!((out.duration - 6.0).abs() < 0.05, "{}", out.duration);
    let of = |rgb: [f64; 3]| rgb.map(|c| c * 255.0);
    let (r, g) = ([200.0, 60.0, 40.0], [80.0, 120.0, 160.0]);
    let mix = |a: [f64; 3], b: [f64; 3], p: f64| std::array::from_fn(|i| a[i] + (b[i] - a[i]) * p);
    let ramp = |x: f64| [x * 255.0; 3];
    let near: Vec<(&str, usize, u32, u32, [f64; 3])> = vec![
        ("a plain clip", 3, 640, 360, r),
        ("the layer in the corner", 3, 1024, 576, g), ("beside the layer", 3, 850, 576, r),
        ("a see-through picture", 12, 256, 144, mix(r, [255.0; 3], 0.25)),
        ("halfway through a dissolve", 37, 640, 360, mix(r, g, 7.0 / 15.0)), ("after it", 50, 640, 360, g),
        ("going to black", 57, 640, 360, mix([0.0; 3], g, 0.5)), ("black", 60, 640, 360, [0.0; 3]), ("coming back", 63, 640, 360, mix([0.0; 3], of(color.grade(r.map(|c| c / 255.0))), 0.5)),
        ("colour", 75, 640, 360, of(color.grade(r.map(|c| c / 255.0)))),
        ("before moving", 90, 320, 360, ramp(0.25)), ("half moved", 105, 640, 360, ramp((640.0 + 0.75 * 640.0) / 1920.0)), ("moved", 119, 640, 360, ramp(0.75)),
        ("twice as fast", 135, 640, 360, [120.0; 3]),
        ("close up", 153, 640, 360, ramp((640.0 + 0.25 * 3840.0) / 5120.0)), ("fading out", 174, 640, 360, ramp((640.0 + 0.25 * 3840.0) / 5120.0 * 0.5)),
    ];
    let mut wrong = vec![];
    for (what, frame, x, y, want) in near {
        let read = |args: &[&str]| { let raw = Command::new("ffmpeg").args(["-v", "error"]).args(args).output().unwrap().stdout; [raw[0] as f64, raw[1] as f64, raw[2] as f64] };
        let crop = |w: u32, h: u32| format!("scale=in_color_matrix=bt709,format=gbrp,crop=4:4:{}:{},scale=1:1:flags=area,format=rgb24", x * w / 1280 - 2, y * h / 720 - 2);
        let got = read(&["-i", to.to_str().unwrap(), "-vf", &format!("select=eq(n\\,{frame}),{}", crop(1280, 720)), "-frames:v", "1", "-f", "rawvideo", "-"]);
        let still = dir.join("still.jpg");
        std::fs::write(&still, film_frame(&film, &assets, frame as f64 / FPS, &[]).unwrap()).unwrap();
        let seen = read(&["-i", still.to_str().unwrap(), "-vf", &crop(1280, 720).replace("scale=in_color_matrix=bt709,", ""), "-frames:v", "1", "-f", "rawvideo", "-"]);
        for (from, got) in [("export", got), ("look", seen)] { if got.iter().zip(&want).any(|(a, b)| (a - b).abs() > 7.0) { wrong.push(format!("{what}, {from}: {got:?}, not {want:.0?}")); } }
    }
    assert!(wrong.is_empty(), "\n{}", wrong.join("\n"));
    std::fs::remove_dir_all(dir).unwrap();
}

/// How loud each tenth of a second of a tone is in a film's sound.
fn tone(film: &Path, hz: u32) -> Vec<f64> {
    let raw = Command::new("ffmpeg").args(["-v", "error", "-i", film.to_str().unwrap(), "-af", &format!("pan=mono|c0=c0,bandpass=f={hz}:width_type=h:w=60,bandpass=f={hz}:width_type=h:w=60"), "-ar", "48000", "-f", "f32le", "-"]).output().unwrap().stdout;
    let all: Vec<f32> = raw.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
    all.chunks(4800).map(|c| (c.iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / c.len() as f64).sqrt() * 2f64.sqrt()).collect()
}

#[test]
fn sounds_are_mixed() {
    let dir = std::env::temp_dir().join(new_id("workprint-sounds-"));
    std::fs::create_dir(&dir).unwrap();
    // The voice is there for the second second only.
    let voice = make(&dir, "voice.mp4", &["-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "aevalsrc='0.4*sin(2*PI*400*t)*between(t,1,2)':d=4:s=48000", "-pix_fmt", "yuv420p", "-c:a", "aac"]);
    let music = make(&dir, "music.wav", &["-f", "lavfi", "-i", "aevalsrc='0.4*sin(2*PI*3000*t)':d=20:s=44100"]);
    let mute = make(&dir, "mute.mp4", &["-f", "lavfi", "-i", "color=blue:s=320x180:r=30:d=4", "-pix_fmt", "yuv420p"]);
    let film = Film { id: "f".into(), name: "f".into(), width: 320, height: 180, overlays: vec![], layers: vec![],
        clips: vec![Clip::new(&voice.id, 0.0, 3.0), Clip::new(&mute.id, 0.0, 1.0), Clip { speed: 2.0, volume: 0.5, ..Clip::new(&voice.id, 0.0, 4.0) }],
        sounds: vec![Sound { id: "m".into(), asset: music.id.clone(), at: 0.0, start: 0.0, end: 20.0, volume: 0.5, fade_in: 0.0, fade_out: 1.0, duck: 0.25 },
            Sound { id: "o".into(), asset: voice.id.clone(), at: 3.6, start: 1.0, end: 1.4, volume: 1.0, fade_in: 0.0, fade_out: 0.0, duck: 1.0 }] };
    let assets = [voice, music, mute];
    let to = dir.join("out.mp4");
    write(&film, &assets, vec![], &to);
    assert!((probe(&to).unwrap().duration - 6.0).abs() < 0.06);
    let near = |got: f64, want: f64| (got - want).abs() < 0.03;
    let (v, m) = (tone(&to, 400), tone(&to, 3000));
    // Said, then a voice-over, then twice as fast at half the volume: at the same pitch.
    for (at, want) in [(5, 0.0), (15, 0.4), (25, 0.0), (35, 0.0), (38, 0.4), (47, 0.2), (55, 0.0)] { assert!(near(v[at], want), "voice at {at}: {} not {want}\n{v:.2?}", v[at]); }
    // The music makes room for both voices, and fades at the end.
    for (at, want) in [(4, 0.2), (15, 0.05), (32, 0.2), (38, 0.05), (59, 0.015)] { assert!(near(m[at], want), "music at {at}: {} not {want}\n{m:.2?}", m[at]); }
    let stop = AtomicBool::new(false);
    let (loud, lufs) = mix::mix(&film, &assets, &dir, Some(-20.0), &stop).unwrap();
    assert!((lufs + 20.0).abs() < 0.3, "{lufs}");
    let heard = mix::listen(&loud, 0, 6.0, &dir).unwrap().unwrap();
    assert!((heard.lufs + 20.0).abs() < 0.3, "{}", heard.lufs);
    assert!(mix::listen(&assets[2].path, 0, 4.0, &dir).unwrap().is_none());
    std::fs::remove_dir_all(dir).unwrap();
}
