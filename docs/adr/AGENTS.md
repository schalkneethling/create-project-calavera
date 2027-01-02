# Writing architecture decision records

An architecture decision record (ADR) tells the person who builds the change what was decided and why. They should finish it without open questions and without rereading one section to check it against another.

## Before you write

- Read the code that the decision affects, and every ADR it touches. Run a command to confirm how a tool behaves, and record the version and the date.
- Ask the owner about scope, public names, and anything that is hard to undo. Decide the rest and give the reason in the ADR.
- Find the open issues that the decision depends on. If the final design is known, make those fixes part of the work and name the order. Do not design an interim version.

## What to write

- Keep to the decisions and the facts they rest on. Leave out the history of the draft and implementation detail that does not limit the design.
- State each rule once, in one numbered decision, and refer to it by number elsewhere. When a rule changes, search the whole file, the linked issues, and the pull request description for the old version.
- Use a table when several cases have different outcomes, such as what stops a command and whether `--force` changes that.
- Name the actor, the condition, and the result. Avoid phrases that need the author to explain them, such as "stays for `clean`".
- Put rejected options under "Alternatives considered", each with its reason.
- Copy the title and metadata format of the most recent accepted ADR. Cite code by file and symbol, because line numbers change.

## Questions a design must answer

Answer those that apply, above all for a command that writes or deletes:

- What happens when a step fails part way? Can the same command find the item again and finish, and could a half-finished step look like the person's edit?
- What does each check miss? Read the function. For example, a folder hash can skip symbolic links and empty folders. Say what cannot be detected, and show it before approval.
- What does the person approve, and can it change between the preview and the write?
- What happens to local edits, to items that depend on this one, and to files that several items share?
- When does `--force` not apply, and what does the message say then?
- What happens when a flag does not arrive, for example because npm kept it, and when the command cannot ask?
- Do the CLI, MCP, and WebMCP surfaces each get this, and why?

Limit every promise to what the design can keep. "All or nothing" is wrong if a failed write can leave half of the work done.

## Before you ask for review

1. Run the `humanizer:humanizer` skill over the whole file and apply the changes it recommends. Keep every decision, fact, and name as it was, and keep the format of the other ADRs. If the skill is not available, tell the owner, and say in the pull request description that the step was not run.
2. Read the file from top to bottom for contradictions.
3. Ask a subagent for an adversarial review, as [PR.md](../../PR.md) describes. Ask it to look for contradictions, failures part way, and claims that the code does not support.

## Review and acceptance

- Reply in every review thread, from the owner or a bot, with what changed or why nothing did. Resolve the thread once its feedback is addressed, and leave it open while a question is open. Bots review each push, so check for new threads before you report that the feedback is addressed.
- Check a finding against the code before you accept or reject it.
- When feedback changes a decision or a claim about the code, repeat the steps under "Before you ask for review" before you ask the owner to accept it.
- Only the owner accepts an ADR. Keep the status at Proposed until then. On acceptance, record the date and the owner's name, and update the notes in other ADRs that call it a proposal.
- After acceptance, open a decision issue first. Once the owner has decided, change the decision through a new ADR or a dated amendment, and add a dated note to the ADR it changes.
