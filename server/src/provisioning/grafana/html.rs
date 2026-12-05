//! The HTML of a Grafana text panel as Markdown (GI-40): the common formatting tags have a
//! Markdown form; scripts and styles go with their content, every other tag goes and its text
//! stays.

/// The Markdown and whether anything was dropped (a tag without a Markdown form, a script or a
/// style, a link whose address is not http, https, mailto or a path).
pub(super) fn to_markdown(html: &str) -> (String, bool) {
    let mut out = String::with_capacity(html.len());
    let mut dropped = false;
    // Open lists (ordered, next number) and links (their address, if kept).
    let mut lists: Vec<(bool, u32)> = Vec::new();
    let mut links: Vec<Option<String>> = Vec::new();
    let mut pre = 0usize;
    let mut rest = html;
    while !rest.is_empty() {
        let Some(open) = rest.find('<') else {
            text(&mut out, rest, pre > 0);
            break;
        };
        text(&mut out, &rest[..open], pre > 0);
        rest = &rest[open..];
        // A comment.
        if let Some(body) = rest.strip_prefix("<!--") {
            rest = body.find("-->").map_or("", |end| &body[end + 3..]);
            continue;
        }
        let Some(close) = rest.find('>') else {
            text(&mut out, rest, pre > 0);
            break;
        };
        let tag = &rest[1..close];
        rest = &rest[close + 1..];
        let closing = tag.starts_with('/');
        let tag = tag.trim_start_matches('/').trim_end_matches('/');
        let name_end = tag.find(|c: char| c.is_whitespace()).unwrap_or(tag.len());
        let name = tag[..name_end].to_ascii_lowercase();
        let attrs = &tag[name_end..];
        match name.as_str() {
            "script" | "style" if !closing => {
                dropped = true;
                let end = format!("</{name}");
                let lower = rest.to_ascii_lowercase();
                rest = match lower.find(&end) {
                    Some(at) => rest[at..].find('>').map_or("", |gt| &rest[at + gt + 1..]),
                    None => "",
                };
            }
            "b" | "strong" => out.push_str("**"),
            "i" | "em" => out.push('*'),
            "code" if pre == 0 => out.push('`'),
            "code" => {}
            "pre" if !closing => {
                pre += 1;
                block(&mut out);
                out.push_str("```\n");
            }
            "pre" => {
                pre = pre.saturating_sub(1);
                if !out.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str("```\n\n");
            }
            "br" => out.push_str(if pre > 0 { "\n" } else { "  \n" }),
            "p" | "div" => block(&mut out),
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if !closing => {
                block(&mut out);
                let level = name[1..].parse::<usize>().unwrap_or(1);
                out.push_str(&"#".repeat(level));
                out.push(' ');
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => block(&mut out),
            "ul" | "ol" if !closing => {
                line(&mut out);
                lists.push((name == "ol", 1));
            }
            "ul" | "ol" => {
                lists.pop();
                block(&mut out);
            }
            "li" if !closing => {
                line(&mut out);
                let depth = lists.len().saturating_sub(1);
                out.push_str(&"  ".repeat(depth));
                match lists.last_mut() {
                    Some((true, n)) => {
                        out.push_str(&format!("{n}. "));
                        *n += 1;
                    }
                    _ => out.push_str("- "),
                }
            }
            "li" => line(&mut out),
            "a" if !closing => {
                let href = attribute(attrs, "href").filter(|h| safe_href(h));
                if href.is_none() {
                    dropped = true;
                } else {
                    out.push('[');
                }
                links.push(href);
            }
            "a" => {
                if let Some(Some(href)) = links.pop() {
                    out.push_str(&format!("]({href})"));
                }
            }
            "span" => {}
            _ => dropped = true,
        }
    }
    // Close what the HTML left open, so the Markdown does not run on.
    while let Some(link) = links.pop() {
        if let Some(href) = link {
            out.push_str(&format!("]({href})"));
        }
    }
    if pre > 0 {
        out.push_str("\n```\n");
    }
    let mut markdown = out;
    while markdown.contains("\n\n\n") {
        markdown = markdown.replace("\n\n\n", "\n\n");
    }
    (markdown.trim().to_string(), dropped)
}

/// Text between tags: entities decoded, white space collapsed outside `pre`.
fn text(out: &mut String, raw: &str, pre: bool) {
    let decoded = decode(raw);
    if pre {
        out.push_str(&decoded);
        return;
    }
    let space = |out: &mut String| {
        if !out.is_empty() && !out.ends_with([' ', '\n', '[']) {
            out.push(' ');
        }
    };
    let words: Vec<&str> = decoded.split_whitespace().collect();
    if words.is_empty() {
        if !decoded.is_empty() {
            space(out);
        }
        return;
    }
    if decoded.starts_with(char::is_whitespace) {
        space(out);
    }
    out.push_str(&words.join(" "));
    if decoded.ends_with(char::is_whitespace) {
        out.push(' ');
    }
}

/// Starts a new paragraph.
fn block(out: &mut String) {
    let trimmed = out.trim_end_matches(' ').len();
    out.truncate(trimmed);
    if !out.is_empty() && !out.ends_with("\n\n") {
        out.push_str(if out.ends_with('\n') { "\n" } else { "\n\n" });
    }
}

/// Starts a new line.
fn line(out: &mut String) {
    let trimmed = out.trim_end_matches(' ').len();
    out.truncate(trimmed);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn decode(raw: &str) -> String {
    raw.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&amp;", "&")
}

/// An attribute's value (`href="..."`, `href='...'` or bare).
fn attribute(attrs: &str, name: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(name) {
        let start = from + at;
        let before_ok = start == 0 || lower.as_bytes()[start - 1].is_ascii_whitespace();
        let after = attrs[start + name.len()..].trim_start();
        if before_ok && let Some(value) = after.strip_prefix('=') {
            let value = value.trim_start();
            let v = match value.chars().next() {
                Some(q @ ('"' | '\'')) => value[1..].split(q).next().unwrap_or(""),
                _ => value.split(|c: char| c.is_whitespace() || c == '>').next().unwrap_or(""),
            };
            return Some(decode(v.trim()));
        }
        from = start + name.len();
    }
    None
}

/// Addresses a Markdown link keeps: http, https, mailto and paths on this server.
fn safe_href(href: &str) -> bool {
    let lower = href.to_ascii_lowercase();
    (lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || href.starts_with('/'))
        && !href.starts_with("//")
        && !href.chars().any(|c| c.is_whitespace() || c.is_control() || c == ')')
}

#[cfg(test)]
mod tests {
    use super::to_markdown;

    #[test]
    fn common_tags_become_markdown_and_the_rest_is_dropped() {
        let (md, dropped) = to_markdown(
            "<h2>Shop</h2><p>Orders are <b>live</b>, see <a href=\"https://example.com/x\">the runbook</a>.</p>\
             <ul><li>one</li><li><em>two</em></li></ul><ol><li>a</li><li>b</li></ol>Line<br>break &amp; <code>x</code>",
        );
        assert!(!dropped, "{md}");
        assert_eq!(
            md,
            "## Shop\n\nOrders are **live**, see [the runbook](https://example.com/x).\n\n- one\n- *two*\n\n1. a\n2. b\n\nLine  \nbreak & `x`"
        );
        let (md, dropped) = to_markdown(
            "<script>alert(1)</script><style>p{}</style><marquee>Hi</marquee> <a href=\"javascript:x\">x</a>",
        );
        assert!(dropped);
        assert_eq!(md, "Hi x");
        let (md, _) = to_markdown("<pre>a  b\n c</pre>");
        assert_eq!(md, "```\na  b\n c\n```");
    }
}
