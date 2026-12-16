//! Native helpers for Fang, shared by the CLI and the TypeScript bridge.
//!
//! These are the hot text-processing primitives used when measuring terminal
//! output: stripping ANSI escape sequences, computing display width (with
//! wide/combining character handling), truncating to a column budget, and
//! counting lines.
//!
//! Zero dependencies so the crate builds offline and fast.

use std::slice;

/// Strip ANSI escape sequences (CSI, OSC, DCS/SOS/PM/APC, charset
/// designators and two-character escapes) from `input`, returning the
/// printable text.
///
/// Unterminated OSC sequences are kept, matching the `strip-ansi` package the
/// TypeScript fallback uses.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        // C1 CSI without a leading ESC.
        if c == '\u{9b}' {
            skip_csi(&mut chars);
            continue;
        }
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek().copied() {
            // CSI: ESC [ ... final byte in @..~
            Some('[') => {
                chars.next();
                skip_csi(&mut chars);
            }
            // OSC: ESC ] ... terminated by BEL or ST (ESC \).
            Some(']') => {
                chars.next();
                consume_osc(&mut chars, &mut out);
            }
            // DCS/SOS/PM/APC: ESC {P,X,^,_} ... terminated by ST.
            Some('P' | 'X' | '^' | '_') => {
                chars.next();
                consume_string(&mut chars);
            }
            // Charset designators and other escapes with intermediates:
            // ESC + 0x20..0x2F* + one final byte 0x30..~.
            Some(next) if ('\u{20}'..='\u{2f}').contains(&next) => {
                while let Some(&c2) = chars.peek() {
                    if !('\u{20}'..='\u{2f}').contains(&c2) {
                        break;
                    }
                    chars.next();
                }
                if let Some(&c2) = chars.peek() {
                    if ('\u{30}'..='\u{7e}').contains(&c2) {
                        chars.next();
                    }
                }
            }
            // Two-character escapes (e.g. ESC =, ESC >).
            Some(next) if ('\u{30}'..='\u{7e}').contains(&next) => {
                chars.next();
            }
            Some(_) => {
                chars.next();
            }
            // A lone trailing ESC is not an escape; keep it.
            None => out.push(c),
        }
    }
    out
}

fn skip_csi(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    for c in chars.by_ref() {
        if ('@'..='~').contains(&c) {
            break;
        }
    }
}

fn consume_string(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    while let Some(c) = chars.next() {
        if c == '\u{7}' {
            return;
        }
        if c == '\u{1b}' && chars.peek() == Some(&'\\') {
            chars.next();
            return;
        }
    }
}

fn consume_osc(chars: &mut std::iter::Peekable<std::str::Chars<'_>>, out: &mut String) {
    let mut consumed = String::new();
    while let Some(c) = chars.next() {
        if c == '\u{7}' {
            return;
        }
        if c == '\u{1b}' && chars.peek() == Some(&'\\') {
            chars.next();
            return;
        }
        consumed.push(c);
    }
    // Unterminated: keep the text, matching strip-ansi.
    out.push('\u{1b}');
    out.push(']');
    out.push_str(&consumed);
}

/// Display width of one char in terminal cells: 0 for combining marks,
/// 2 for East Asian wide/fullwidth, 1 otherwise.
fn char_width(c: char) -> usize {
    let cp = c as u32;
    // Combining marks and zero-width characters.
    if matches!(cp,
        0x0300..=0x036F | 0x0483..=0x0489 | 0x0591..=0x05BD | 0x0610..=0x061A |
        0x064B..=0x065F | 0x0900..=0x0903 | 0x093A..=0x094F | 0x0951..=0x0957 |
        0x200B..=0x200F | 0x2028..=0x202E | 0xFE00..=0xFE0F | 0xFE20..=0xFE2F |
        0xE0100..=0xE01EF
    ) {
        return 0;
    }
    // East Asian Wide and Fullwidth ranges (simplified).
    if matches!(cp,
        0x1100..=0x115F | 0x2E80..=0x303E | 0x3041..=0x33FF | 0x3400..=0x4DBF |
        0x4E00..=0x9FFF | 0xA000..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF |
        0xFE30..=0xFE4F | 0xFF00..=0xFF60 | 0xFFE0..=0xFFE6 |
        0x1F300..=0x1F64F | 0x1F900..=0x1F9FF | 0x20000..=0x3FFFD
    ) {
        return 2;
    }
    1
}

/// Display width in terminal cells, ignoring ANSI escape sequences.
pub fn display_width(input: &str) -> usize {
    strip_ansi(input).chars().map(char_width).sum()
}

/// Truncate `input` to at most `max_width` display cells. ANSI sequences are
/// stripped first so the result is plain text of known width.
pub fn truncate_to_width(input: &str, max_width: usize) -> String {
    let plain = strip_ansi(input);
    let mut width = 0;
    let mut out = String::new();
    for c in plain.chars() {
        let w = char_width(c);
        if width + w > max_width {
            break;
        }
        width += w;
        out.push(c);
    }
    out
}

/// Number of lines (`\n` count + 1 for non-empty trailing content).
pub fn count_lines(input: &str) -> usize {
    if input.is_empty() {
        return 0;
    }
    input.lines().count()
}

// ===========================================================================
// C ABI for the TypeScript bridge (loaded with Bun FFI).
//
// Every function takes UTF-8 bytes; the string-returning ones write into a
// caller-provided buffer and return the byte length the result needs. Callers
// size the buffer from the input length: strip and truncate never grow.
// Bump ABI_VERSION when a signature changes so a stale shared library is
// rejected instead of misread.
// ===========================================================================

pub const ABI_VERSION: u32 = 1;

unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if ptr.is_null() || len == 0 {
        &[]
    } else {
        slice::from_raw_parts(ptr, len)
    }
}

fn as_str(bytes: &[u8]) -> &str {
    // The bridge always sends TextEncoder output, which is valid UTF-8.
    std::str::from_utf8(bytes).unwrap_or_default()
}

fn write_out(out: *mut u8, cap: usize, text: &str) -> usize {
    let bytes = text.as_bytes();
    if !out.is_null() && cap > 0 {
        let n = bytes.len().min(cap);
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, n) };
    }
    bytes.len()
}

/// ABI marker: the bridge refuses a library that does not match.
#[no_mangle]
pub extern "C" fn fang_abi_version() -> u32 {
    ABI_VERSION
}

/// # Safety
///
/// `ptr` must point to `len` readable bytes, or be null with `len == 0`.
/// The Bun FFI bridge upholds this with live typed arrays.
#[no_mangle]
pub unsafe extern "C" fn fang_display_width(ptr: *const u8, len: usize) -> usize {
    let bytes = unsafe { input(ptr, len) };
    display_width(as_str(bytes))
}

/// # Safety
///
/// As [`fang_display_width`], plus: `out` must point to `cap` writable bytes,
/// or be null with `cap == 0`.
#[no_mangle]
pub unsafe extern "C" fn fang_strip_ansi(
    ptr: *const u8,
    len: usize,
    out: *mut u8,
    cap: usize,
) -> usize {
    let bytes = unsafe { input(ptr, len) };
    write_out(out, cap, &strip_ansi(as_str(bytes)))
}

/// # Safety
///
/// As [`fang_strip_ansi`].
#[no_mangle]
pub unsafe extern "C" fn fang_truncate_width(
    ptr: *const u8,
    len: usize,
    max_width: usize,
    out: *mut u8,
    cap: usize,
) -> usize {
    let bytes = unsafe { input(ptr, len) };
    write_out(out, cap, &truncate_to_width(as_str(bytes), max_width))
}

/// # Safety
///
/// As [`fang_display_width`].
#[no_mangle]
pub unsafe extern "C" fn fang_count_lines(ptr: *const u8, len: usize) -> usize {
    let bytes = unsafe { input(ptr, len) };
    count_lines(as_str(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_csi_color_codes() {
        assert_eq!(strip_ansi("\u{1b}[31mred\u{1b}[0m"), "red");
    }

    #[test]
    fn strips_osc_hyperlinks() {
        let link = "\u{1b}]8;;https://example.com\u{7}text\u{1b}]8;;\u{7}";
        assert_eq!(strip_ansi(link), "text");
    }

    #[test]
    fn width_ignores_ansi() {
        assert_eq!(display_width("\u{1b}[1mbold\u{1b}[0m"), 4);
    }

    #[test]
    fn width_counts_wide_and_combining() {
        assert_eq!(display_width("漢字"), 4); // two wide chars
        assert_eq!(display_width("e\u{301}"), 1); // e + combining accent
    }

    #[test]
    fn truncates_without_splitting_wide_chars() {
        assert_eq!(truncate_to_width("漢字", 3), "漢"); // can't fit 2nd wide char
        assert_eq!(truncate_to_width("\u{1b}[31mabcdef\u{1b}[0m", 3), "abc");
    }

    #[test]
    fn counts_lines() {
        assert_eq!(count_lines(""), 0);
        assert_eq!(count_lines("a"), 1);
        assert_eq!(count_lines("a\nb\nc"), 3);
    }

    #[test]
    fn strips_dcs_and_apc_strings() {
        assert_eq!(strip_ansi("\u{1b}P1;2|payload\u{1b}\\after"), "after");
        assert_eq!(strip_ansi("\u{1b}_Gpayload\u{1b}\\after"), "after");
    }

    #[test]
    fn strips_charset_designators() {
        assert_eq!(strip_ansi("\u{1b}(Btext"), "text");
    }

    #[test]
    fn strips_c1_csi() {
        assert_eq!(strip_ansi("\u{9b}31mred"), "red");
    }

    #[test]
    fn keeps_a_lone_trailing_esc() {
        assert_eq!(strip_ansi("lone\u{1b}"), "lone\u{1b}");
    }

    #[test]
    fn keeps_unterminated_osc() {
        assert_eq!(strip_ansi("\u{1b}]8;;nope"), "\u{1b}]8;;nope");
    }
}
