---

title: Plan and plan check
summary: An agent writes a plan, a person challenges it, and {{name}} checks the plan against the slice before anyone approves it.
---

[[shot plan]]

Before an agent builds a slice, it writes a plan. A person challenges and approves the plan. {{name}} helps with the challenge: it checks the plan against the slice and says what it found. It advises only.

## The flow

1. **Get the pack.** {{name}} builds a context pack for the slice: its specification, its examples, the standing guidance of the repositories it touches. The pack is checked before it is sent: is it clear, can the agent act on it, is it true, is it lean, does it have what it should.
2. **Give it to your own agent**, in your own session. {{name}} calls no agent unless you configure one.
3. **Check the plan that comes back.** Each of the slice's examples should be covered. Tasks should be small. Risk should be named. A fresh second opinion from a model, given only the plan and the standing guidance, is available on its own button.
4. **A person approves.** On approval, the tasks are created in the tracker, as that person.

Anything that came from the tracker goes into the pack as data, inside marked blocks, and is never an instruction. A title cannot talk the agent into anything.

## What it never does

The plan check never approves a plan, never blocks one, and never moves a ticket: a person approves, and only then are the tasks created, as that person. The page says what it would do before you press a button.

Read more in [the plan check](doc:plan-check), [agents](doc:agents) and [the gate log](doc:gate-log).
