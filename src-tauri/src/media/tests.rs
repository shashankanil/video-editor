//! These run against whichever video backend this computer uses.
use super::*;
use crate::store::{Clip, Film};
use std::{process::Command, sync::atomic::AtomicBool};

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
