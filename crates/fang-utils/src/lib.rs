//! Native helpers for Fang, shared by the CLI and the TypeScript bridge.
//!
//! These are the hot text-processing primitives used when measuring terminal
//! output: stripping ANSI escape sequences, computing display width (with
//! wide/combining character handling), truncating to a column budget, and
//! counting lines.
//!
//! Zero dependencies so the crate builds offline and fast.

/// Strip ANSI escape sequences (CSI, OSC and single-character escapes)
/// from `input`, returning the printable text.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            // CSI: ESC [ ... final byte in @..~
            Some('[') => {
                chars.next();
                for c2 in chars.by_ref() {
                    if ('@'..='~').contains(&c2) {
                        break;
                    }
                }
            }
            // OSC: ESC ] ... terminated by BEL or ST (ESC \)
            Some(']') => {
                chars.next();
                while let Some(c2) = chars.next() {
                    if c2 == '\u{7}' {
                        break;
                    }
                    if c2 == '\u{1b}' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            // Other single-character escapes (e.g. ESC c).
            Some(_) => {
                chars.next();
            }
            None => {}
        }
    }
    out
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
}
