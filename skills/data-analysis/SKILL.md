---
name: data-analysis
description: Analyze CSV, JSON, logs, or structured datasets using Python scripts, compute metrics, and produce verified summaries or charts.
---

# Data Analysis

1. Inspect the file schema and sample rows first (`read_file` with small line ranges).
2. Write reproducible analysis scripts to the session `scratch` directory and run them via `run_command`.
3. Never invent numbers or extrapolate unprinted statistics—report only computed values from tool stdout or saved files.
4. Package findings and methodology into a user-facing Markdown artifact.
