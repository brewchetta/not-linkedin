---
id: interviews-question-types-technical-and-problem-solving-questions
title: Technical and problem-solving questions
area: interviews
audience: person
level: all
tags: [interview, technical, coding, system-design, problem-solving]
summary: How to approach coding, system design and domain questions by clarifying, structuring, solving and checking while thinking aloud.
status: reviewed
last_reviewed: 2026-12-10
question_type: technical
---

# Technical and problem-solving questions

## What this kind of question is

A technical question tests whether you can do the practical work of the role or reason well about its problems. The form depends on the field. In software roles it may be a coding exercise, a system design discussion or a debugging scenario. In other fields it may be a domain question such as "How would you reconcile two accounts that do not match?", "How would you plan a lesson for mixed abilities?" or "What steps would you take to troubleshoot a network that keeps dropping?"

Typical phrasings include "Write a function that...", "How would you design...", "What is the difference between X and Y?", "How would you debug...", "Walk me through how you would approach...", and "Explain this to someone who is not an expert". Some interviews use a live exercise, a take-home task or a whiteboard. Others are conversational.

What these questions share is a task or concept to be worked through rather than a story to be told. You are expected to show how you reason, not merely to produce a final answer. Many are intentionally underspecified, and some are harder than you can finish in the time, so the process matters at least as much as completion.

If the format is unknown, ask the recruiter beforehand what to expect and whether you may use your own tools. Preparation is far more useful when you know whether it is a whiteboard, a shared editor or a discussion.

## Why interviewers ask it

Interviewers want proof of skill, but they also want to see your working habits. A technical question shows how you handle ambiguity, whether you ask good questions, how you break a big problem into smaller ones, how you respond to hints, and whether you notice your own mistakes.

A weak answer often starts too fast. The candidate hears the question, begins typing or talking, and realises ten minutes later they solved the wrong problem. Other weak patterns include silence, so the interviewer cannot see any thinking, bluffing about things they do not know, becoming defensive when corrected, or never testing the solution.

A strong answer is calm and organised. The candidate restates the problem, asks about constraints, outlines an approach before diving in, builds a simple version first, and tests it with an example. When they are wrong, they say so and adjust. Even an incomplete solution can impress if the reasoning is clear and honest.

Interviewers also pay attention to communication. Being able to explain a technical idea in plain language to a teammate is part of the job. A correct answer delivered in confusing jargon is less valuable than a simple, well-explained approach.

Remember that nobody expects perfection. Interviewers often choose problems with several possible answers.

## A strategy you can reuse

Use four steps: clarify, structure, solve, check. Think aloud throughout.

Clarify: restate the problem in your own words, ask about inputs, limits and what a good result looks like, and name your assumptions. For design questions, ask about scale, users and priorities. Structure: before the details, sketch the plan. Name the main pieces, or the steps you will take, and choose a simple approach first. Say why you picked it. Solve: work through the plan in small steps, speaking as you go. Build a working basic version, then improve it if time allows. If you see a trade-off, name it: "This is simpler but slower for large inputs; I'd start here and optimise if needed." Check: test with a small example, look at edge cases such as empty input or unusual values, and read your work back for mistakes.

Thinking aloud is a skill. Say what you are considering and why, but avoid narrating every keystroke. It lets the interviewer follow and nudge you.

When you are stuck, do not freeze. Say so calmly: "I'm not sure about this part. Let me try a smaller example." Break the problem down, solve a simpler version, or write what you do know. If a hint comes, thank the interviewer and use it. Asking for a hint is acceptable, and handling it gracefully is a good sign.

If you do not know something, say so and describe how you would find out.

## Worked example

Question: "Write a function that tells whether a word reads the same forwards and backwards."

A strong outline: Clarify: "Should I ignore case and spaces? What about an empty string?" The interviewer says to ignore case, and treat empty as true. Structure: "My plan is to compare the first and last characters and move inward. That's one pass and needs no extra memory." Solve: write the loop, speaking as you go: "I keep two positions, one at each end, and move them toward the middle; if any pair differs, I return false." Check: "Let me test with 'Level', which should be true, then 'ab', which should be false, then the empty string. With one letter, the loop never runs and it returns true, which is right."

A common weak answer: the candidate silently writes code, reverses the string, compares it and says "done". It may be correct, but the interviewer has seen no questions, no reasoning, no tests and no sign that the candidate would notice a problem with spaces or capital letters. If the interviewer follows up with a variation, the candidate has no reasoning to build on.

The strong answer is not longer because it is cleverer. It is better because it makes the thinking visible.

## Pitfalls and variations

Common mistakes include rushing to code, not asking questions, staying silent, over-engineering a first version, never testing, and arguing with the interviewer. Another is memorising answers to well-known problems without understanding them, since a small twist exposes the gap. Practise by solving problems out loud, alone or with a friend, so thinking aloud feels normal.

Do not bluff. Saying "I haven't used that, but I would approach it by..." is respected. Guessing confidently and being wrong is not. If you realise mid-answer that you made an error, correct it openly. Interviewers often care more about how you recover than whether you ever slipped.

Manage time. Give a simple answer first, then improve. A half-finished perfect solution is worse than a complete simple one.

Disguised versions include take-home assignments, pair-programming sessions, "teach me something you know", debugging a broken example, and reviewing someone's work. The same clarify, structure, solve, check routine fits them all. For roles outside software, replace code with the steps of your craft: ask about the context, outline the method, perform it and verify the result.
