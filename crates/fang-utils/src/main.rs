//! CLI front-end for the native helpers.
//!
//! Usage:
//!   fang-utils width <text>          display width in terminal cells
//!   fang-utils strip <text>          text without ANSI escapes
//!   fang-utils truncate <n> <text>   truncate to n cells
//!   fang-utils lines [file]          line count of a file (or stdin)

use std::io::Read;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = args.first().map(String::as_str).unwrap_or("help");
    let rest = args.get(1..).unwrap_or(&[]).join(" ");

    match command {
        "width" => println!("{}", fang_utils::display_width(&rest)),
        "strip" => println!("{}", fang_utils::strip_ansi(&rest)),
        "truncate" => {
            let width: usize = args.get(1).and_then(|n| n.parse().ok()).unwrap_or(80);
            let text = args.get(2..).unwrap_or(&[]).join(" ");
            println!("{}", fang_utils::truncate_to_width(&text, width));
        }
        "lines" => {
            let text = match args.get(1) {
                Some(path) => std::fs::read_to_string(path).unwrap_or_default(),
                None => {
                    let mut buffer = String::new();
                    std::io::stdin().read_to_string(&mut buffer).ok();
                    buffer
                }
            };
            println!("{}", fang_utils::count_lines(&text));
        }
        _ => {
            eprintln!("Usage: fang-utils <width|strip|truncate|lines> [args]");
            std::process::exit(1);
        }
    }
}
