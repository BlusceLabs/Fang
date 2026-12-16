//! CLI front-end for the native helpers.
//!
//! Usage:
//!   fang-utils width <text|->          display width in terminal cells
//!   fang-utils strip <text|->          text without ANSI escapes
//!   fang-utils truncate <n> <text|->   truncate to n cells
//!   fang-utils lines [file]            line count of a file (or stdin)
//!
//! A `-` text argument (or, for `lines`, no argument) reads stdin, which is
//! how the TypeScript bridge passes payloads past the OS argument limit.

use std::io::Read;

fn read_stdin() -> String {
    let mut buffer = String::new();
    std::io::stdin().read_to_string(&mut buffer).ok();
    buffer
}

/// The text argument, reading stdin when it is `-`.
fn text(rest: &[String]) -> String {
    let joined = rest.join(" ");
    if joined == "-" {
        read_stdin()
    } else {
        joined
    }
}

fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map_or("help", String::as_str);
    let rest = args.get(1..).unwrap_or(&[]);

    match command {
        "width" => println!("{}", fang_utils::display_width(&text(rest))),
        "strip" => println!("{}", fang_utils::strip_ansi(&text(rest))),
        "truncate" => {
            let width: usize = rest.first().and_then(|n| n.parse().ok()).unwrap_or(80);
            let body = rest.get(1..).unwrap_or(&[]);
            println!("{}", fang_utils::truncate_to_width(&text(body), width));
        }
        "lines" => {
            let text = match args.get(1) {
                Some(path) => std::fs::read_to_string(path).unwrap_or_default(),
                None => read_stdin(),
            };
            println!("{}", fang_utils::count_lines(&text));
        }
        _ => {
            eprintln!("Usage: fang-utils <width|strip|truncate|lines> [args]");
            return std::process::ExitCode::FAILURE;
        }
    }
    std::process::ExitCode::SUCCESS
}
