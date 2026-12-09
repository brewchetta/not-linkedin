# The knowledge base: authoring guide

These Markdown files are the **knowledge base** for the site chatbot ("First Mate"): career advice and "how NotLinkedIn works" help. In a later step each document is cut into chunks, turned into embeddings and stored in a vector database, and a `search_knowledge` tool lets the chatbot look chunks up. Nothing here is wired into the chatbot yet.

The rules below are **checked by code**: `src/lib/knowledge-docs.ts` holds them and `src/lib/knowledge.test.ts` runs them on every file, so `npm test` (and CI) fails on a badly formed document. Run `npm test` after writing or editing a document and fix every message it prints.

## Why the rules are strict

A chunk is read **alone**, away from the rest of its document. So every `##` section must make sense by itself. One section = one chunk.

## Where a document goes

`knowledge/<area>/<slug>.md`, lowercase letters, digits and dashes only. A document may sit one level deeper only in `interviews/question-types/`.

| Area folder | What belongs there |
| --- | --- |
| `resumes` | resumes, bullets, cover letters, applications |
| `interviews` | interview stages, preparation, question bank; `question-types/` = one strategy document per kind of question |
| `search` | finding and reading jobs, networking, tracking, scams |
| `offers` | pay components, negotiation, contracts in plain words |
| `employers` | how a **person** judges an employer (reviews, the company score, red flags) |
| `industries` | one primer per industry |
| `skills` | learning paths, describing skills honestly |
| `work` | life after the offer: first 90 days, managers, raises, resigning |
| `site` | how NotLinkedIn itself works (must be exactly true, see below) |
| `employers-guide` | advice for **companies** (writing listings, fair screening) |
| `templates` | short copyable messages and formulas, one per section |
| `glossary` | one term per section |
| `portfolio` | portfolio advice and example projects by industry |

## Front matter (required)

```
---
id: resumes-achievement-bullets
title: Writing achievement bullets
area: resumes
audience: person
level: all
tags: [resume, bullets, metrics]
summary: One sentence (20 to 200 characters) saying what the document helps with.
status: draft
last_reviewed: 2026-12-09
---
```

- `id`: the path without `.md`, slashes turned into dashes (`interviews/question-types/behavioral-questions.md` has id `interviews-question-types-behavioral-questions`). Never reuse an id: it becomes the chunk id prefix.
- `area`: the folder name. `audience`: `person`, `company` or `both`. `level`: `student`, `early`, `mid`, `senior` or `all`.
- `tags`: 1 to 8, lowercase words joined by dashes, in `[square, brackets]`.
- `status`: `draft` until a person has fact-checked it, then `reviewed`. Only `reviewed` documents are meant to be embedded.
- `last_reviewed`: a real date, `YYYY-MM-DD`.
- Optional `site_links: [/matches, /profile/edit]`: pages of this app the document relates to (allowed: `/matches`, `/search`, `/profile/edit`, `/shortlist`, `/login`, `/signup`).
- Optional `question_type` (interview documents only): `behavioral`, `situational`, `introduction`, `weakness-failure-conflict`, `leadership`, `motivation`, `technical`, `case-estimation`, `culture-fit`, `curveball`, `compensation`, `inappropriate`, `questions-for-employer`.
- Optional `portfolio_applicability` (portfolio documents only): `expected`, `helpful` or `rare`.

The front matter syntax is tiny: `key: value` lines, lists in square brackets, no quotes, no comments.

## Body rules

1. One `# Title` line (the same text as `title`), then `##` sections. **No `###`** and nothing between the title and the first `##`.
2. **Each `##` section is 150 to 400 words** (words = runs of non-space characters). The `glossary` and `templates` areas may go down to 30 words, because one term or one message per section is the point.
3. **Each section stands alone.** Repeat the subject in the section instead of saying "as mentioned above", "see below", "the previous section" or "the next section" (the check refuses those phrases). A reader who only sees this section must still understand it.
4. **No tables** (they chunk badly). Use short lists or sentences.
5. Concrete beats generic: put a before/after example or a word-for-word script in the section that teaches the idea.
6. **Plain, neutral voice.** No pirate talk; the chatbot adds the voice when it answers. Second person ("you") is fine.

## Content rules

- **Original writing only.** Do not paste from books, articles or other sites. Avoid statistics ("80 percent of recruiters...") unless you can name and date the source in the text; prefer advice that does not depend on a number.
- **No salary figures and no claims about specific employers.** Never name real people or real companies' internals. Examples use made-up names.
- **No personal data**, no real people's stories, no user data from this site.
- **Honest advice only.** No guarantees ("this will get you the job"). Call out bad tricks (inventing experience, keyword stuffing, lying on a resume) as bad advice and say why they backfire.
- **Jurisdiction.** Most norms here are US norms: say "mostly US norms; laws differ elsewhere" where it matters. Anything legal (contracts, non-competes, discrimination, pay transparency) ends with "General information, not legal advice."
- **Protected characteristics.** Advice about illegal or inappropriate interview questions is written from the candidate's side (how to respond). Never coach anyone to discriminate. Employer documents must say not to ask about or use protected characteristics.
- **Portfolio projects** must never involve real patient, customer or employer-confidential data, and never suggest breaking a licence or terms of service.

## Special document kinds

### Interview question-type documents (`interviews/question-types/`, with `question_type`)
Exactly these five `##` sections, in this order, so every kind of question is taught the same way:
1. `What this kind of question is` (recognisable phrasings)
2. `Why interviewers ask it` (what is really being tested; what a weak vs a strong answer signals)
3. `A strategy you can reuse` (a named framework the reader can apply to a question they have never seen)
4. `Worked example` (one realistic question, a strong answer outline, one common weak answer and what is wrong with it)
5. `Pitfalls and variations` (common mistakes, and the same question in disguise)

The overview document in that folder has no `question_type` and no fixed sections.

### Portfolio project lists (`portfolio/`, `portfolio_applicability: expected` or `helpful`)
Each project is its own `##` section whose **heading is the project name**. Each section covers: the problem it solves; three sizes (a weekend, two to four weeks, a capstone); what to deliver and how to show it; one common mistake; and **a line that starts with `Skills shown:`** followed by comma-separated skill names (a line of its own). Use the exact names from `src/lib/common-skills.ts` where the skill is listed there (for example `React`, `SQL`, `Data Analysis`, `Figma`), so that a "missing skill" on the match page can find a project that demonstrates it. For fields where portfolios are unusual use `portfolio_applicability: rare` and say what to show instead (certifications, supervised hours, volunteering, references); those documents need no `Skills shown:` lines.

### `site/` documents (how NotLinkedIn works)
These must be **exactly true**. Derive every claim from `CLAUDE.md` and the code or migrations it names, never from memory, and re-check the document whenever the feature changes. Privacy promises are stated in plain words. Do not mention table or column names; describe what the person sees and what others can see.

## Checklist before setting `status: reviewed`

- [ ] `npm test` passes (every message fixed).
- [ ] Each section makes sense when read alone.
- [ ] Facts and numbers are ones you can defend; nothing that only sounds plausible.
- [ ] No guarantees, no salary figures, no named employers, no copied text.
- [ ] Legal topics carry the disclaimer; jurisdiction is stated.
- [ ] A person other than the author has read it.
