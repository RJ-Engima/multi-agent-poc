---
name: task-planning
description: Plan and execute complex multi-step user requests with structured checklists, artifacts, and verification. Use whenever a task spans 3 or more steps or requires coordinating multiple tools/subagents.
---

# Task Planning & Execution

1. Break ambiguous or multi-step goals into 3 to 8 concrete, imperative steps using `update_steps`.
2. Update `update_focus` as you transition between major phases (research -> execution -> verification).
3. Delegate independent parallel investigations to `research` subagents (`invoke_subagent`) or `run_workflow`.
4. Verify deliverables against the user's request before marking the final step `done`.
5. Save substantial final outputs as user-facing artifacts (`write_file` with `is_artifact: true`) and summarize key takeaways concisely.
