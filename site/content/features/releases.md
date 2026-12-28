---

title: Releases and deployments
summary: A deployment is a technical event. A release is a business decision with a named owner. They are two things, and the product keeps them apart.
---

[[shot release]]

Deploy is frequent, dull and invisible to users, because the work goes to production dark, behind a flag that is off. Release is a decision to switch it on for someone. Most delivery tools run the two together. {{name}} keeps them apart.

- A **deployment** is a fix version: a set of tasks that went to production. It has a change log and a test summary.
- A **release** is an issue of its own, which holds slices behind one release flag. It has the needed-by date, the documents, the decision, and a flag removal task on it.

[[shot releases]]

## A release's page

It sorts the slices into the ones that are proved and ready, the ones that are dark and safe to ship, and the ones that need attention, and says why for each. Release owners record their decision on the page. A defect raised against the release that is still open is pointed out on it, in a banner. Nothing is prevented.

The documents are drawn from the tracker when the page is asked for, and say when and from what. A decision is bound to the pack by a hash, so a decision can always be traced to the exact documents it was made on.

## One rule runs through it

A failure newer than a pass undoes the pass. Proof is not a badge. It is the latest word.

[[shot deployment]]

Read more in [proof and release](doc:release) and [the environment map](doc:systems).
