# RadIntel demo script

Task RI-DEMO-001, November 2026. A click-by-click script for presenting RadIntel to a prospective
client on the presenter's Windows laptop. Everything shown uses **synthetic data only**. Part A
runs entirely in the browser (demo mode); Part B adds a real answer from a local AI model.

Total time: about 20–25 minutes (Part A 12–15, Part B 6–8, questions extra).

## What you must not claim

- All patients, studies, images and reports are synthetic. No real patient data was used.
- RadIntel is not cleared or accepted for clinical or diagnostic use. The viewer is a synthetic
  engineering proof; clinical acceptance (M07D-2) has not been done.
- Demo signatures in Part A are labelled simulations with no clinical validity.
- Template answers come only from the selected approved templates. They are **not clinical
  advice** and are never inserted into a report.
- Institutional login (single sign-on), production hosting and document extraction are not part
  of this demo; they are planned work.

## Before the meeting (once)

1. Laptop on AC power. Close other apps using port 5173 or 5184.
2. In `RadIntel-AI.Frontend`: `npm.cmd ci`, then `npm.cmd run viewer:prepare` (verifies the pinned
   viewer files; needs the internet once).
3. For Part B: install Ollama, run `ollama pull qwen3:1.7b`, and check that the backend
   repository `RadIntel-AI` sits next to the frontend folder and builds (`dotnet build`).
4. Rehearse both parts end to end once on the day.

## Part A — workflow, reporting, signing and viewer (demo mode)

Start in two PowerShell terminals in `RadIntel-AI.Frontend`:

```powershell
# Terminal 1: synthetic viewer host
npm.cmd run viewer:serve
```

```powershell
# Terminal 2: demo UI with the viewer proof enabled
$env:VITE_DEMO_MODE = 'true'
$env:VITE_ENABLE_VIEWER_PROOF = 'true'
$env:VITE_VIEWER_ORIGIN = 'http://127.0.0.1:5184'
npm.cmd run dev -- --port 5173 --strictPort
```

Open **http://127.0.0.1:5173** exactly. Reloading the page resets all demo data. Part A runs entirely in the browser: a simulated API stands in for the server, so MFA, signing and the audit trail are **simulations** of the real server's behaviour, and the demo user holds every role, including Administrator. Describe server enforcement as how the real backend behaves (it is covered by the backend and real-API tests), not as something this screen proves.

1. **Overview (1 min).** Select **Explore demo workspace**. Point out the dashboard counts, the
   facility name and "Clinician in control": every final report needs explicit physician review.
2. **Worklist (1 min).** Open **Study worklist**. Show search and filters (modality, status,
   priority). In the real product, a user with only the Radiologist role sees patient details of an unassigned acquired study only after claiming it; the demo user has all roles, so details are visible here.
3. **Claim and report (3 min).** Open the CT **Chest** study of **Demo Alex Morgan** (urgent). Select
   **Claim study**, then **Create report**. Fill **Examination**, **Findings** and **Impression**
   with short synthetic text. Note that **Submit for review** stays disabled until the revision
   is saved. Select **Save revision** ("Revision saved to server."; in Part A the "server" is the simulated API).
4. **Review and sign (2 min).** Select **Submit for review**, then **Review & sign**. Show that
   signing is disabled until the confirmation box ("I verified patient identity…") is ticked and
   that the real server requires recent MFA and freezes this exact revision (simulated here). Tick it and select
   **Sign revision 1**. Show the immutable history and the addendum option on the signed report.
5. **Viewer (4 min).** Open the CT **Abdomen & pelvis** study of **Demo Robin Parker**. Claim it and select
   **Create report**; type a sentence in **Findings** (do not save). Select the linked synthetic
   study, then **Open synthetic viewer proof** (if the viewer shows a notice, choose **Confirm and
   hide**). Show:
   - the identity and orientation labels, "slice n of m" and pixel spacing;
   - **Next slice** / **Previous slice** and the **Series** selector;
   - the approved tools only: **Window/level**, **Zoom**, **Pan**, **Length** (drag across the
     synthetic circle; the label reads "Length: n.n mm") and **Reset view**;
   - **Close viewer proof**: the unsaved Findings text is still there.
   - Optional: the X-ray **Left wrist** study of **Demo Jamie Quinn** shows the safe message for
     an unsupported image format while manual reporting stays available.
6. **Template questions, demo answer (1 min, optional).** On the MR **Brain** study of **Demo Sam Taylor**, the
   **Ask about approved templates** panel answers from template text with the badge
   **Demo (simulated)**. Mention that Part B shows the same panel with a real local model.
7. **Administration and audit (1 min).** Open **Audit trail**: in the real product every clinical
   action is recorded by the server; here the simulated API records the demo actions. Show **Report templates** (published, versioned templates).

## Part B — template questions with a real local AI model

In `RadIntel-AI.Frontend`, with Ollama running:

```powershell
npm.cmd run demo:local-ai
```

It checks Ollama and the model, starts a temporary database, the backend (Development mode,
Ollama provider) and the frontend, and creates a synthetic organization, two studies and two
published templates. Start-up takes about 2–3 minutes; do it before the meeting starts or while
presenting Part A after stopping Part A's terminal 2 (both use port 5173).

1. Open **http://127.0.0.1:5173**. Sign in with the three values in the `sign-in.txt` file the
   launcher prints (access token, development user ID, organization UUID), tick **Simulate recent
   MFA for local workflow tests** and select **Connect to institution**. Do not show that file on
   the projector.
2. Open the CT **Chest** study of **Synthetic Demo Patient A**. In **Ask about approved templates**, the CT
   template is pre-selected because it matches the study's modality.
3. Ask: _"What should the technique section state?"_. The first answer takes about 10–15 s on
   CPU, later ones about 4 s. Show the badges **Answer from selected templates** and **Local model
   (Ollama)**, the answer and its **Sources**.
4. Ask something the templates do not cover to show that the answer stays limited to the selected
   templates. Point out the fixed notice: "Answers come only from the selected templates. Not
   clinical advice; verify before use."
5. Stop with **Ctrl+C** (or type `q` and press Enter). The launcher stops every process it
   started, confirms the temporary PostgreSQL has stopped, deletes the temporary folder and
   prints "Done. Nothing from this demo remains." only when all of that succeeded. If Windows then
   asks "Terminate batch job (Y/N)?", answer **Y**. If it prints "Cleanup is incomplete", follow the
   folder path and `pg_ctl stop` command it prints.

## If something goes wrong

| Symptom                                                        | Action                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| "Port 5173 is in use"                                          | Stop the other dev server (Part A terminal 2) and retry.                                               |
| Launcher: Ollama not reachable / model not installed           | Start the Ollama app or run `ollama pull qwen3:1.7b`; the launcher starts nothing until this is fixed. |
| "Local AI answer unavailable. Manual reporting is unaffected." | Ollama stopped or timed out; restart Ollama and ask again. Continue the workflow meanwhile.            |
| Viewer shows "A diagnostic viewer is not configured"           | Part A terminal 2 was started without the three `VITE_` variables, or terminal 1 is not running.       |
| Anything else during Part A                                    | Reload the page: demo data resets to the start state.                                                  |
