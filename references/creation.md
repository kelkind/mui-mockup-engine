# Create a mockup from requirements

1. Identify the user's task, screens, required actions and states, explicit visual constraints, and simulated boundaries. Prefer a few purposeful screens. Make reversible layout decisions from the [design guidance](design.md). Ask only if an unresolved requirement would materially change the prototype. Prefer v1 for static screens and v2 when supported state or scenarios are required.
2. Initialize an unused workspace using the requested major, exact version, or latest stable default. Run rendering setup if capture or preview is part of the request. Check Chromium availability before capture. Retain the default native theme unless a custom one was requested, then use [theme validation and application](themes.md#agent-workflow).
3. Use the [composition guide](components.md), then inspect the installed types and relevant behavior for uncertain props or compositions. Read the [static specification contract](mockups.md#document-and-node-rules) and, for v2, [interactions](interactions.md#agent-workflow). Write a separate candidate with stable, semantic screen and node IDs. Put real values and synthetic examples in the design. Preserve stated business requirements and disclose unsupported behavior.
4. Validate the candidate before creating the accepted specification. Use engine diagnostics for focused corrections. Creation establishes revision history. Generate and capture the requested states. Read structured diagnostics and review images when available. Route post-acceptance corrections through [targeted revisions](revisions.md#agent-workflow).
5. Share the resulting screenshots, pinned MUI version, theme, screens, assumptions, and simulated boundaries. Export only when requested.

```sh
npm run --silent cli -- init demo --mui 7
npm run --silent cli -- render setup demo
npm run --silent cli -- component inspect demo TextField
npm run --silent cli -- spec validate demo --file "$candidate"
npm run --silent cli -- spec create demo --file "$candidate"
npm run --silent cli -- generate demo
npm run --silent cli -- render demo
```

A short Markdown brief is optional for multi-session or requirement-heavy work. Keep it in the workspace root as `design-brief.md`, separate from the accepted spec and revision store. Record original requirements, constraints, significant assumptions, and approved decisions with their source. Consult it before consequential revisions and update only when an explicit requirement or decision changes. Routine one-screen mockups can keep this context in the conversation.
