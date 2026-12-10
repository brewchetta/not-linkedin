---
id: portfolio-software-and-web-projects
title: Software and web portfolio projects
area: portfolio
audience: person
level: all
tags: [portfolio, software, web-development, projects, programming]
summary: Seven realistic project ideas for a software or web developer portfolio, each in three sizes, with what to deliver, a common mistake and the skills it shows.
status: reviewed
last_reviewed: 2026-12-10
portfolio_applicability: expected
---

# Software and web portfolio projects

## Tool-Lending Tracker

Problem it solves: a neighborhood group lends out ladders, drills and other tools, and tracks who has what on paper. Items get lost and nobody knows what is available. You build a small web app that lists items, records loans and shows what is overdue.

Weekend version: a single page with a list of items and a button to mark each one lent or returned, stored in the browser or a small file. Two-to-four-week version: add accounts, a real database, a loan history and an overdue view, and deploy it to a free hosting tier. Capstone version: add reminders, an admin role, automated tests and a short guide for the group, then actually offer it to a real club.

What to deliver: a live demo with sample data, a repository with a clear readme (what it does, how to run it, how data is stored), and a one-page write-up of your design decisions. Use invented people and items; never real names.

Common mistake: building features nobody asked for, such as a social feed, instead of finishing the core loan flow and handling the awkward cases (returning an item twice, lending something already lent).

Skills shown: React, TypeScript, PostgreSQL, REST APIs, Git

## Public Transit Arrivals Dashboard

Problem it solves: commuters want one glance at the next buses or trains for their usual stops. Many transit agencies publish open schedule or real-time data, and you build a small dashboard that turns it into something easy to read.

Weekend version: pick one agency whose data terms allow reuse, fetch a single feed and show the next arrivals for one stop. Two-to-four-week version: let people save favorite stops, handle loading and error states, cache responses so you respect rate limits, and add a clear layout for phones. Capstone version: add a small backend that fetches the feed on a schedule, a simple history of delays, and tests for the code that parses the feed.

What to deliver: a hosted demo, the code, and a short note about the data source and its terms. Explain how you keep requests within the allowed limits.

Common mistake: calling the public API from every visitor's browser with no caching, which breaks usage rules and fails the first time the service is slow. Also keep any API key out of your repository.

Skills shown: REST APIs, JavaScript, Node.js, HTML, CSS

## Command-Line Expense Splitter

Problem it solves: friends sharing a trip or a flat lose track of who owes whom. You write a command-line tool that records shared expenses and prints the smallest set of payments that settles everyone.

Weekend version: read a text or CSV file of expenses and print each person's balance. Two-to-four-week version: add commands to add expenses, split unevenly, save data between runs and print a settlement plan. Capstone version: package it so others can install it, add thorough tests including awkward cases such as rounding cents, and publish documentation.

What to deliver: the repository with install instructions, a short recorded terminal session or screenshots of typical use, and a test suite that others can run with one command. Show a few example input files made up by you.

Common mistake: using floating-point numbers for money and getting results that are off by a cent. Decide how you will represent amounts and write a test that proves it works.

Skills shown: Python, Unit Testing, Git, Data Modeling

## Link Shortener With Click Statistics

Problem it solves: people sharing links want shorter addresses and want to know whether anyone clicked. You build a small service that creates short codes, redirects visitors and counts visits.

Weekend version: a server with two routes, one to create a short link and one to redirect, storing links in a database. Two-to-four-week version: add click counts by day, input validation, protection against creating links to harmful addresses, and rate limiting. Capstone version: package the service in containers, add a simple dashboard, load-test it, and document what happens when the database is slow.

What to deliver: a running demo, an API description, an architecture sketch and the code. Mention what you store about visitors and why; collecting less is better.

Common mistake: ignoring security basics. An open redirect, unchecked input or an unprotected admin page makes the project a warning sign rather than a strength.

Skills shown: Node.js, PostgreSQL, REST APIs, Docker, Redis

## Recipe Scaling and Shopping List App

Problem it solves: home cooks need to change a recipe from four servings to nine and then combine several recipes into one shopping list. You build a front-end application that does the arithmetic correctly and groups ingredients.

Weekend version: one recipe with a servings control that rescales quantities. Two-to-four-week version: several recipes, unit handling (cups to grams where you can do it correctly), a combined shopping list and offline saving. Capstone version: add a recipe import form, accessibility checks with a keyboard and screen reader, and a test suite for the quantity logic.

What to deliver: a hosted app, a repository, and screenshots of the awkward cases you handled, such as fractions and "a pinch". Use recipes you wrote or that are clearly in the public domain.

Common mistake: copying recipes or images from websites without permission. Write your own sample recipes or use properly licensed material and credit it.

Skills shown: React, TypeScript, JavaScript, CSS, Unit Testing

## Open-Source Contribution Series

Problem it solves: employers want proof that you can read other people's code and work with reviewers. You make a few small, accepted contributions to open-source projects that welcome newcomers.

Weekend version: fix a typo or unclear sentence in the documentation of a project, following its contribution guide. Two-to-four-week version: fix one or two small, well-labeled beginner issues, writing a clear description and responding to review comments. Capstone version: take on a medium issue, add tests, and write a short post about what you learned.

What to deliver: links to your merged changes, with a note on what each one did and what you learned from the feedback. A few accepted changes are more convincing than many opened and abandoned ones.

Common mistake: opening large unrequested changes or flooding maintainers with trivial edits. Read the contribution rules, comment on the issue first, and accept "no" politely.

Skills shown: Git, Agile, Unit Testing, JavaScript

## Automated Test and Deploy Pipeline

Problem it solves: small teams break things by deploying by hand. You take a small sample application and add an automated pipeline that runs checks on every change and deploys it only when they pass.

Weekend version: add a workflow that installs dependencies and runs the tests and a linter on each pull request. Two-to-four-week version: add a build step, a container image, and an automatic deploy to a free hosting tier for the main branch. Capstone version: add preview environments, a rollback plan, secret handling and a short runbook for failures.

What to deliver: the repository with the pipeline definition, a screenshot of a failing run and a passing run, and a one-page explanation of what each stage protects against. Use a sample application you wrote.

Common mistake: committing passwords or API keys to the repository to make the pipeline work. Use the platform's secret storage and show that you did.

Skills shown: CI/CD, GitHub Actions, Docker, DevOps, Git
