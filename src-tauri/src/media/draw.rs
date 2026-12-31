//! Puts pictures together without a Mac: what Core Image does there, done by hand.

use super::plan::{self, Shown};
use crate::store::Color;
use std::sync::Arc;

/// Red, green, blue and how solid, a byte each, from the top left.
#[derive(Clone)]
pub struct Picture { pub width: usize, pub height: usize, pub data: Arc<Vec<u8>> }

#[derive(Default)]
pub struct Tables(Vec<(Color, Arc<Vec<[f32; 3]>>)>);
impl Tables {
    fn of(&mut self, color: &Color) -> Arc<Vec<[f32; 3]>> {
        if let Some(t) = self.0.iter().find(|t| t.0 == *color) { return t.1.clone(); }
        let new = Arc::new(plan::table(color));
        self.0.push((*color, new.clone()));
        new
    }
}
fn grade(table: &[[f32; 3]], c: [f32; 3]) -> [f32; 3] {
    let at = c.map(|v| (v / 255.0 * 32.0).clamp(0.0, 32.0));
    let low = at.map(|v| (v as usize).min(31));
    let share = [at[0] - low[0] as f32, at[1] - low[1] as f32, at[2] - low[2] as f32];
    let mut out = [0.0; 3];
    for corner in 0..8 {
        let up = [corner & 1, corner >> 1 & 1, corner >> 2 & 1];
        let weight: f32 = (0..3).map(|i| if up[i] == 1 { share[i] } else { 1.0 - share[i] }).product();
        let t = table[(low[0] + up[0]) + (low[1] + up[1]) * 33 + (low[2] + up[2]) * 1089];
        for i in 0..3 { out[i] += t[i] * weight * 255.0; }
    }
    out
}

/// Do rows of a frame on every core.
fn rows(frame: &mut [u8], width: usize, work: impl Fn(usize, &mut [u8]) + Sync) {
    let row = width * 4;
    let each = (frame.len() / row).div_ceil(std::thread::available_parallelism().map_or(4, |n| n.get().min(16))).max(1);
    std::thread::scope(|s| for (n, part) in frame.chunks_mut(each * row).enumerate() {
        let work = &work;
        s.spawn(move || for (i, line) in part.chunks_mut(row).enumerate() { work(n * each + i, line) });
    });
}

fn over(under: &mut [u8], c: [f32; 3], alpha: f32) { for i in 0..3 { under[i] = (under[i] as f32 + (c[i] - under[i] as f32) * alpha + 0.5) as u8; } }

/// Draw everything on black, then the designs, which are the size of the frame or are made so.
pub fn compose(shown: &[(Shown, Picture)], designs: &[Picture], width: usize, height: usize, tables: &mut Tables) -> Vec<u8> {
    let mut frame = [0, 0, 0, 255].repeat(width * height);
    let whole = [0.0, 0.0, width as f64, height as f64];
    let designs: Vec<_> = designs.iter().map(|d| (Shown { of: String::new(), asset: String::new(), at: 0.0, place: whole, within: whole, opacity: 1.0, backed: false, color: None }, d.clone())).collect();
    for (s, p) in shown.iter().chain(&designs) {
        if s.opacity <= 0.0 { continue }
        let table = s.color.as_ref().map(|c| tables.of(c));
        let [x, y, w, h] = s.place;
        let [wx, wy, ww, wh] = s.within;
        // A pixel belongs to whatever covers its middle.
        let edge = |a: f64, most: usize| ((a - 0.5).ceil().max(0.0) as usize).min(most);
        let (left, right, top, bottom) = (edge(x.max(wx), width), edge((x + w).min(wx + ww), width), edge(y.max(wy), height), edge((y + h).min(wy + wh), height));
        let (sx, sy) = (p.width as f64 / w, p.height as f64 / h);
        let opacity = s.opacity as f32;
        let same = (sx - 1.0).abs() < 1e-9 && (sy - 1.0).abs() < 1e-9 && x.fract() == 0.0 && y.fract() == 0.0;
        rows(&mut frame, width, |row, line| {
            // Black around a clip fades with it.
            if s.backed && opacity < 1.0 { for (n, out) in line.chunks_exact_mut(4).enumerate() { if !(top..bottom).contains(&row) || !(left..right).contains(&n) { over(out, [0.0; 3], opacity); } } }
            else if s.backed { for (n, out) in line.chunks_exact_mut(4).enumerate() { if !(top..bottom).contains(&row) || !(left..right).contains(&n) { out[..3].fill(0); } } }
            if !(top..bottom).contains(&row) { return }
            let v = ((row as f64 + 0.5 - y) * sy - 0.5).clamp(0.0, p.height as f64 - 1.0);
            let (v0, fv) = (v as usize, v.fract() as f32);
            let (first, second) = (v0 * p.width * 4, (v0 + 1).min(p.height - 1) * p.width * 4);
            for col in left..right {
                let (c, a) = if same {
                    let q = &p.data[first + (col as f64 - x) as usize * 4..][..4];
                    ([q[0] as f32, q[1] as f32, q[2] as f32], q[3] as f32 / 255.0)
                } else {
                    let u = ((col as f64 + 0.5 - x) * sx - 0.5).clamp(0.0, p.width as f64 - 1.0);
                    let (u0, fu) = (u as usize * 4, u.fract() as f32);
                    let u1 = (u as usize + 1).min(p.width - 1) * 4;
                    let (mut sum, mut alpha) = ([0.0; 3], 0.0);
                    for (at, weight) in [(first + u0, (1.0 - fu) * (1.0 - fv)), (first + u1, fu * (1.0 - fv)), (second + u0, (1.0 - fu) * fv), (second + u1, fu * fv)] {
                        let q = &p.data[at..at + 4];
                        let k = weight * q[3] as f32 / 255.0;
                        for i in 0..3 { sum[i] += q[i] as f32 * k; }
                        alpha += k;
                    }
                    if alpha > 0.0 { sum = sum.map(|c| c / alpha); }
                    (sum, alpha)
                };
                let c = table.as_ref().map_or(c, |t| grade(t, c));
                let out = &mut line[col * 4..col * 4 + 4];
                if s.backed { over(out, c.map(|v| v * a), opacity); } else if a > 0.0 { over(out, c, a * opacity); }
            }
        });
    }
    frame
}
