---

title: "The model: feature, slice, task"
summary: Three words for the work, mapped onto the tracker you already have.
---

[[shot slices]]

The whole product is built around three words.

| Word        | Meaning                                                    | In Jira, by default |
| :---------- | :--------------------------------------------------------- | :------------------ |
| **Feature** | Something a user can do, as it is named on the roadmap     | Epic                |
| **Slice**   | One version of a feature that could be released on its own | Story               |
| **Task**    | A technical piece of a slice, and the unit of deployment   | Sub-task            |

A slice is the thing a person can see working. "A customer can file a claim" is a feature. "A customer can file a claim with a photo of the receipt" is a slice of it: small enough to build, prove and release alone, and named for what the user can do.

A task is how the slice is built: a data change, a backend change, an app change. Tasks are deployed. Slices are released. That difference is the reason the two words exist.

## Intent and proof

{{nameStory}}

Each slice carries its **intent**: a short specification with examples, and what is out of scope. It collects **proof**: for each example, a result in each environment, by a person or by a build. {{name}} shows the two together and says where they do not match: an example with no proof, proof against a stand-in only, a pass undone by a later failure.

## Where it all lives

In your tracker. {{name}} reads Jira, GitHub and Confluence, and keeps what it must keep as notes on tickets. It has no database of work. If you turn it off, your tickets are as they were.

Read more in [how to use it](doc:guide), [Specify](doc:specify) and [Shape](doc:shape).
