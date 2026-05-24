# Slidelang — Design Decisions & Trade-offs

A one-page defense of the key engineering choices. Each is a deliberate trade-off: what I chose, the alternative I rejected, why, and what it costs.

---

**1. Structured spec (deck-as-code), not a pixel canvas.**
*Rejected:* emitting positioned objects directly, like PowerPoint/Slides AI.
*Why:* only structured data is verifiable — you can't write a validator for a flat image. The verification layer, repair loop, diffability, and re-runnable templates all fall out of this one choice.
*Cost:* I build the editor myself instead of getting a mature canvas for free.

**2. Detect-and-repair on command, not continuous autonomous "self-healing."**
*Rejected:* silently validating + fixing after every keystroke.
*Why:* in a tool humans co-author, silent self-modification destroys trust and the audit trail. Repair is explicit and logs every change, so the human stays in control.
*Cost:* not "fully autonomous" — but that's a UX decision, not a missing capability.

**3. Fix-or-flag, not fix-everything.**
*Rejected:* auto-repositioning for reading order, fabricating chart data, inventing alt text.
*Why:* I fix what's deterministic and verifiable (geometry, styling); I refuse to guess at meaning/intent. Guessing produces confident-but-wrong output — the exact failure the product exists to prevent.
*Cost:* some issues are flagged for the human rather than auto-fixed — by design.

**4. Two validators: estimated (server) + measured (browser).**
*Rejected:* picking only one.
*Why:* the server estimate runs headless/portable (CLI, CI, no browser) and catches most issues anywhere; the browser pass measures real rendered DOM (`scrollHeight`, `getBoundingClientRect`) for ground-truth accuracy. Separating them gives both.
*Cost:* two code paths for overflow detection — accepted for portability + accuracy.

**5. Deterministic repair, not "ask the LLM to fix it."**
*Rejected:* sending the broken deck back to the model.
*Why:* deterministic repair is fast (no round-trip), free, reproducible, and provably converges to zero issues. You don't fix a trust problem with the same untrusted component that caused it.
*Cost:* repair logic is hand-written rules, not open-ended — which is the point.

**6. Pure shared ES modules, not a framework.**
*Rejected:* React/Vue for the UI.
*Why:* the same validation logic runs on server and browser with no drift — one definition of "correct" — and is trivially unit-testable in isolation. The depth area is the logic, not the chrome.
*Cost:* hand-rolled UI; accepted because verification is the product.

**7. Deterministic fallback, not LLM-required.**
*Rejected:* "no API key, no app."
*Why:* AI-native ≠ AI-dependent. A deterministic generator/reviser keeps the app demoable and resilient when the model is down, and gives a fast, reproducible test harness that doesn't burn API calls or add nondeterminism.
*Cost:* fallback output is rougher than the model's — it's a safety net, not the headline.

---

**Known weakness (volunteered):** the server-side text-overflow check is an *estimate* (glyph-width heuristic), not true font metrics, so it can mis-call edge cases. This is why the measured browser pass exists as the accurate backstop. The weakness is acknowledged and mitigated by design, not ignored.

**The pattern:** every choice has a named alternative, a reason for rejecting it, and an honest cost. The goal isn't flawless choices — it's deliberate ones I can reason about.
