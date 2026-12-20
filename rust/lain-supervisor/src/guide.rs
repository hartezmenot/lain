//! THE GUIDE — which phase a coding turn is in, and the one thing to do next.
//!
//! A model left to choose its own rhythm spends output tokens choosing it. The
//! facts that settle the question (what was read, edited, checked, what failed)
//! are countable, so they are counted by the client (src/guide.js) and judged
//! here, by rules. Nothing here talks to a model or reads a project.
//!
//! SILENCE IS AN ANSWER: `say` is empty when the model is already doing the right
//! thing, because every line sent is paid for on every request.

use crate::json::Value;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Check { None, Pass, Fail }

#[derive(Debug, Clone)]
pub struct Facts {
    pub kind: String,
    pub effort: String,
    pub plan_mode: bool,
    pub read_only: bool,
    pub calls: u32,
    pub edits: u32,
    /// The newest check run AFTER the last edit.
    pub check: Check,
    /// How many times the same call has failed, or given the same result, with no edit in between.
    pub repeats: u32,
    pub todos: u32,
    pub open: u32,
}

impl Facts {
    pub fn from_value(v: &Value) -> Facts {
        let n = |k: &str| v.num(k).unwrap_or(0.0).max(0.0) as u32;
        let b = |k: &str| matches!(v.get(k), Some(Value::Bool(true)));
        Facts {
            kind: v.str("kind"),
            effort: v.str("effort"),
            plan_mode: b("plan_mode"),
            read_only: b("read_only"),
            calls: n("calls"),
            edits: n("edits"),
            check: match v.str("check").as_str() { "pass" => Check::Pass, "fail" => Check::Fail, _ => Check::None },
            repeats: n("repeats"),
            todos: n("todos"),
            open: n("open"),
        }
    }
}

/// Work with enough parts that a written list pays for itself.
fn many_parts(kind: &str) -> bool { matches!(kind, "project" | "sweep" | "refactor" | "strip") }

/// Calls without an edit before reading has become the problem.
fn read_budget(f: &Facts) -> u32 {
    let base = match f.effort.as_str() { "high" => 14, "xhigh" | "max" => 18, _ => 10 };
    if many_parts(&f.kind) { base + 4 } else { base }
}

fn first_read(kind: &str) -> &'static str {
    match kind {
        "bugfix" => "Read the code at fault and its callers, several reads in one response. Find callers by searching for imports of the file: an import can rename the function.",
        "sweep" | "refactor" | "strip" => "Find every user first: search for the name and for imports of its file, since an import can rename it. Send the searches in one response.",
        "implement" => "Read the closest existing pattern, its test and the place that will call the new code, in one response.",
        "project" => "List the folder, then decide the files. Do not read further unless something is already there.",
        _ => "",
    }
}

/// The decision: (phase, instruction). First match wins, most urgent first.
pub fn decide(f: &Facts) -> (&'static str, &'static str) {
    if f.repeats >= 2 {
        return ("RECOVER", "The same call gave the same result twice. Do not send it again: read that result, then change the input, fix the cause, or report.");
    }
    if f.plan_mode {
        return ("PLAN", if f.calls >= read_budget(f) { "You have read enough. Present the plan with exit_plan now." } else { "" });
    }
    if f.read_only {
        return ("READ", if f.calls >= read_budget(f) { "You have read enough. Answer now from what you found." } else { "" });
    }
    if f.edits > 0 {
        return match f.check {
            Check::Fail => ("FIX", "The check failed after your edit. Fix the first failure at its cause with the smallest edit, then run the same check again."),
            Check::Pass if f.open > 0 => ("FINISH", "The check passes. Do the open checklist items, or tick off the ones already done, then report."),
            Check::Pass => ("REPORT", "The check passes. If every stated requirement is met, report now. Do not re-read or re-run anything."),
            Check::None if f.kind == "bugfix" => ("WRITE", "If the lines around the fault repeat the same mistake, fix those too: it is one cause. Then run the narrowest check that covers the edits."),
            Check::None => ("WRITE", "Finish the remaining edits, then run the narrowest check that covers them. Report without one only if no check applies."),
        };
    }
    if f.calls == 0 {
        return ("READ", first_read(&f.kind));
    }
    if many_parts(&f.kind) && f.todos == 0 {
        return ("PLAN", "This has several parts. Write the checklist once with todo_write (3 to 6 items), in the same response as your next call.");
    }
    if f.calls >= read_budget(f) {
        return ("WRITE", "Many calls and no edit yet. Make the smallest change now. If the task only asks for an answer, give it now.");
    }
    ("READ", "")
}

pub fn reply(req: &Value) -> Value {
    let (phase, say) = decide(&Facts::from_value(req));
    let mut v = Value::obj();
    v.set("ok", Value::Bool(true));
    v.set("op", Value::s("guide"));
    v.set("phase", Value::s(phase));
    v.set("say", Value::s(say));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(line: &str) -> Facts { Facts::from_value(&crate::json::parse(line).unwrap()) }
    fn phase(line: &str) -> &'static str { decide(&facts(line)).0 }
    fn say(line: &str) -> &'static str { decide(&facts(line)).1 }

    #[test]
    fn a_small_fix_goes_read_write_check_report_and_is_never_asked_for_a_list() {
        assert_eq!(phase(r#"{"kind":"bugfix"}"#), "READ");
        assert!(say(r#"{"kind":"bugfix"}"#).contains("imports"));
        assert_eq!(say(r#"{"kind":"bugfix","calls":3}"#), "", "reading normally: nothing to say");
        assert_eq!(phase(r#"{"kind":"bugfix","calls":4,"edits":1}"#), "WRITE");
        assert_eq!(phase(r#"{"kind":"bugfix","calls":5,"edits":1,"check":"pass"}"#), "REPORT");
        for calls in 0..30 {
            assert!(!say(&format!(r#"{{"kind":"bugfix","calls":{calls}}}"#)).contains("checklist"));
        }
    }

    #[test]
    fn work_with_many_parts_is_planned_once() {
        assert_eq!(phase(r#"{"kind":"sweep","calls":1}"#), "PLAN");
        assert_eq!(phase(r#"{"kind":"sweep","calls":2,"todos":4,"open":4}"#), "READ");
    }

    #[test]
    fn failures_outrank_everything_else() {
        assert_eq!(phase(r#"{"kind":"bugfix","calls":6,"edits":1,"check":"fail"}"#), "FIX");
        assert_eq!(phase(r#"{"kind":"bugfix","calls":6,"edits":1,"check":"fail","repeats":2}"#), "RECOVER");
    }

    #[test]
    fn a_fix_covers_the_same_mistake_beside_it() {
        assert!(say(r#"{"kind":"bugfix","calls":4,"edits":1}"#).contains("same mistake"));
        assert!(!say(r#"{"kind":"implement","calls":4,"edits":1}"#).contains("same mistake"));
    }

    #[test]
    fn open_items_hold_back_the_report() {
        assert_eq!(phase(r#"{"calls":9,"edits":2,"check":"pass","todos":3,"open":1}"#), "FINISH");
    }

    #[test]
    fn reading_has_a_budget_and_effort_widens_it() {
        assert_eq!(phase(r#"{"kind":"bugfix","effort":"low","calls":10}"#), "WRITE");
        assert_eq!(phase(r#"{"kind":"bugfix","effort":"max","calls":10}"#), "READ");
    }

    #[test]
    fn nobody_who_cannot_write_is_told_to() {
        for calls in 0..40 {
            assert_eq!(phase(&format!(r#"{{"read_only":true,"calls":{calls}}}"#)), "READ");
            assert_eq!(phase(&format!(r#"{{"plan_mode":true,"calls":{calls}}}"#)), "PLAN");
        }
    }
}
