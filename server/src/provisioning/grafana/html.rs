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
    let mut code = 0usize;
    // Where the last opening mark (`**`, `*`, `` ` ``) ends, and its length, while no text
    // followed it.
    let mut opened: Option<(usize, usize)> = None;
    let mut rest = html;
    while !rest.is_empty() {
        let Some(open) = rest.find('<') else {
            text(&mut out, rest, pre > 0, code > 0, &mut opened);
            break;
        };
        text(&mut out, &rest[..open], pre > 0, code > 0, &mut opened);
        rest = &rest[open..];
        // A comment.
        if let Some(body) = rest.strip_prefix("<!--") {
            rest = body.find("-->").map_or("", |end| &body[end + 3..]);
            continue;
        }
        let Some(close) = rest.find('>') else {
            text(&mut out, rest, pre > 0, code > 0, &mut opened);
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
            "b" | "strong" => mark(&mut out, "**", closing, &mut opened),
            "i" | "em" => mark(&mut out, "*", closing, &mut opened),
            "code" if pre == 0 => {
                code = if closing { code.saturating_sub(1) } else { code + 1 };
                mark(&mut out, "`", closing, &mut opened);
            }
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

/// Text between tags: entities decoded, white space collapsed and Markdown's marks escaped
/// outside `pre` (and outside inline code, which shows its text as it is). White space right
/// after an opening mark goes before it, since `** x**` is no emphasis.
fn text(out: &mut String, raw: &str, pre: bool, code: bool, opened: &mut Option<(usize, usize)>) {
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
    if decoded.starts_with(char::is_whitespace) {
        match *opened {
            Some((end, len)) if end == out.len() => {
                let start = end - len;
                if start > 0 && !out[..start].ends_with([' ', '\n']) {
                    out.insert(start, ' ');
                    *opened = Some((end + 1, len));
                }
            }
            _ => space(out),
        }
    }
    if words.is_empty() {
        return;
    }
    *opened = None;
    let joined = words.join(" ");
    if code {
        out.push_str(&joined);
    } else {
        escape(out, &joined);
    }
    if decoded.ends_with(char::is_whitespace) {
        out.push(' ');
    }
}

/// `text` with a backslash before the characters Markdown reads as marks: emphasis, code and the
/// start of a link anywhere (Grafana's `[[name]]` stays), and at the start of a line what would
/// begin a heading, quote, list or numbered list.
fn escape(out: &mut String, text: &str) {
    let line_start = out.is_empty() || out.ends_with('\n');
    let chars: Vec<char> = text.chars().collect();
    // Digits at the line's start, then `.` or `)`: a numbered list.
    let digits = if line_start { chars.iter().take_while(|c| c.is_ascii_digit()).count() } else { 0 };
    for (k, &c) in chars.iter().enumerate() {
        let variable = c == '[' && (chars.get(k + 1) == Some(&'[') || (k > 0 && chars[k - 1] == '['));
        let at_start = line_start && k == 0 && matches!(c, '#' | '>' | '-' | '+');
        let numbered = digits > 0 && k == digits && matches!(c, '.' | ')');
        if matches!(c, '\\' | '*' | '_' | '`') || (c == '[' && !variable) || at_start || numbered {
            out.push('\\');
        }
        out.push(c);
    }
}

/// An emphasis or code mark. A closing one goes before the white space that ends its text and
/// drops an empty pair.
fn mark(out: &mut String, mark: &str, closing: bool, opened: &mut Option<(usize, usize)>) {
    if !closing {
        out.push_str(mark);
        *opened = Some((out.len(), mark.len()));
        return;
    }
    if let Some((end, len)) = opened.take()
        && end == out.len()
        && len == mark.len()
    {
        out.truncate(end - len);
        return;
    }
    let trimmed = out.trim_end_matches(' ').len();
    let spaced = trimmed < out.len();
    out.truncate(trimmed);
    out.push_str(mark);
    if spaced {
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

    /// Text that looks like Markdown stays text; marks do not enclose white space (review R3).
    #[test]
    fn marks_in_text_are_escaped_and_spaces_stay_outside_emphasis() {
        let (md, _) = to_markdown("<p># not a heading</p><p>1. not a list, 2) neither</p><p>- no item</p>");
        assert_eq!(md, "\\# not a heading\n\n1\\. not a list, 2) neither\n\n\\- no item");
        let (md, _) = to_markdown("a*b*c _d_ [e](f) \\ `g` [[var]] $x");
        assert_eq!(md, "a\\*b\\*c \\_d\\_ \\[e](f) \\\\ \\`g\\` [[var]] $x");
        let (md, _) = to_markdown("x<b> bold </b>y and<i> soft</i>, <b></b>z <code>a*b</code>");
        assert_eq!(md, "x **bold** y and *soft*, z `a*b`");
        let (md, _) = to_markdown("<pre>*kept*</pre>");
        assert_eq!(md, "```\n*kept*\n```");
    }
}
