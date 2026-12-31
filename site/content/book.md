---

title: How it follows the book
summary: {{name}} is the working system for the delivery model in "{{book}}". This page shows which ideas became which pages.
---

{{name}} is the working system for the delivery model in the book _{{book}}_. The book argues for slices a user can see, for proof before release, and for keeping deployment and release apart. This site does not reproduce the book. It quotes it briefly where that explains a design choice, and points you to the book for the argument.

{{nameStory}}

## From the book to the product

| An idea in the book                                                            | Where it is in {{name}}                                                                              |
| :----------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| Name a slice for what the user can do                                          | The [slice](/features/model/) is the unit on every board, and a slice named by number is pointed out |
| Walk the board from the right: what is closest to done, what is stuck          | [Walk the board](/features/board/)                                                                   |
| The roadmap is the ordered list, redrawn for people who do not read boards     | The [roadmap](/features/roadmap-reporting/), with ranges and never a single promised date            |
| Limit work in progress                                                         | Limits on the [boards](/features/board/), shown as advice                                            |
| Deployment is technical and dull; release is a business decision with an owner | [Releases and deployments](/features/releases/)                                                      |
| Merge dark, behind a flag                                                      | [Dark code and flags](/features/flags/)                                                              |
| Checking is not building                                                       | The [review page](/features/review/) starts fresh and is asked to prove the work wrong               |
| Humans decide, machines point things out                                       | [Gates that comment](/features/gates/), and everything else                                          |
| Released is not done                                                           | [Learn](/features/specify-learn-operate/): an expectation before, a decision after                   |
| Plan before an agent builds, and have a person challenge the plan              | [Plan and plan check](/features/plan/)                                                               |

## Where the product goes beyond the book

The book describes a way of working. A tool has to make choices the book does not. Where the product chose, the docs say so, and the choice is open to argument. The two that matter most: the record is kept as notes in your tracker and not in a database of its own, and every rule that could block is made advice.

## Quoting

The docs quote the book in a few places, briefly, with the chapter. If you want the argument, read the book.
