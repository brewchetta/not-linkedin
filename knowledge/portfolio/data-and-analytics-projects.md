---
id: portfolio-data-and-analytics-projects
title: Data and analytics portfolio projects
area: portfolio
audience: person
level: all
tags: [portfolio, data-analysis, analytics, sql, projects]
summary: Seven realistic project ideas for a data or analytics portfolio using public data, each in three sizes, with what to deliver, a common mistake and the skills it shows.
status: reviewed
last_reviewed: 2026-12-10
portfolio_applicability: expected
---

# Data and analytics portfolio projects

## Bike-Share Usage Analysis

Problem it solves: a city bike-share program wants to know when and where bikes run short. Many programs publish anonymized trip records as open data, so you can analyze real patterns without touching anyone's private information.

Weekend version: download one month of trips, clean the columns and answer two questions, such as the busiest hours and the most popular start stations, with two clear charts. Two-to-four-week version: load a year of data into a database, write SQL to measure demand by weekday and weather season, and recommend where to add bikes. Capstone version: build a reproducible analysis with a written report, a dashboard and a short list of recommendations with the uncertainty stated.

What to deliver: a notebook or report that someone can rerun, the SQL queries, charts with labeled axes, and a one-page summary written for a non-technical manager. Cite the data source and its licence.

Common mistake: showing charts without a decision. Every chart should lead to a statement such as "add capacity at these five stations", and you should say how confident you are.

Skills shown: SQL, Data Analysis, Python, Pandas, Data Modeling

## Service Request Response-Time Dashboard

Problem it solves: residents report potholes, broken lights and other issues to a city, and managers want to know which requests wait longest. Open city data often includes request and closing dates.

Weekend version: calculate the days from opening to closing for one request type and chart the typical wait. Two-to-four-week version: compare neighborhoods and request types, handle missing and impossible dates, and build an interactive dashboard with filters. Capstone version: add a monthly refresh, a data quality page and a short memo recommending where to focus staff.

What to deliver: a published dashboard or screenshots, a data dictionary, and a list of the cleaning decisions you made and why. State what the data cannot tell you, such as why one area is slower.

Common mistake: treating the average as the whole story. A few extreme cases can hide how most people experience the service, so show the median and the spread too.

Skills shown: Tableau, Power BI, SQL, Data Analysis, Statistics

## Weather and Energy Use Study

Problem it solves: a small utility or a household wants to know how much of the energy use is explained by temperature. You combine public weather records with public energy-use data and quantify the relationship.

Weekend version: pick one region, plot daily temperature against daily energy use and describe the pattern in plain words. Two-to-four-week version: fit a simple regression, check whether it works for both summer and winter, and report errors honestly. Capstone version: build a forecasting model, compare it with a naive baseline, and write about when it fails.

What to deliver: a report with the question, data sources, method, a chart that a non-statistician can read, and a limitations paragraph. Include code or a spreadsheet so the result can be reproduced.

Common mistake: claiming that temperature causes usage changes with no further evidence. Say "is associated with" unless you have a design that supports causal claims, and mention other factors you did not measure.

Skills shown: Statistics, Python, Data Analysis, Forecasting, NumPy

## Municipal Budget Explorer

Problem it solves: city budgets are long documents that few residents read. You turn a published budget into an interactive explanation of where money goes and how that changed over several years.

Weekend version: take one year of a public budget table in a spreadsheet and build a chart of the largest categories. Two-to-four-week version: combine several years, adjust for inflation using a stated method, and add drill-downs from department to line item. Capstone version: publish a small explorable site with plain-language explanations and a note on how you checked your totals.

What to deliver: the workbook or dashboard, the cleaned data file, and a methods note stating where each number came from. Verify that your totals match the source totals and say so.

Common mistake: changing categories between years without telling the reader, which makes trends look real when they are only relabeling.

Skills shown: Microsoft Excel, Data Analysis, Budgeting, Tableau

## A/B Test Analysis on a Public Dataset

Problem it solves: product teams run experiments and need someone to say whether a difference is real. Several public datasets contain experiment-style data, or you can simulate one with a clearly stated method.

Weekend version: compare conversion rates between two groups and report the difference with a plain explanation. Two-to-four-week version: calculate confidence intervals, check sample sizes and the experiment design, and explain what a significant result does and does not mean. Capstone version: write a full experiment plan and analysis, including how long the test should run before you look at results.

What to deliver: a short report covering the hypothesis, method, result, a decision and the risks. Include the code. If the data is simulated, say so on the first line.

Common mistake: stopping the test as soon as the result looks good, which inflates false positives. State your stopping rule before you analyze.

Skills shown: Statistics, Python, Data Analysis, SQL

## Public Data Pipeline

Problem it solves: analysts spend a lot of time collecting and refreshing data by hand. You build an automated process that fetches data from a public source, cleans it and loads it into a database on a schedule.

Weekend version: a script that downloads one file, cleans it and writes it to a local database. Two-to-four-week version: schedule it daily, add checks for missing or duplicated rows, and log failures. Capstone version: use an orchestration tool, add tests and alerts, and build a simple report on top of the stored data.

What to deliver: the code, a diagram of the flow, sample logs including one failure and how it was handled, and notes on data licence and request limits.

Common mistake: building the pipeline with no data checks, so bad input quietly flows into reports. Show at least one check that stops a bad load.

Skills shown: ETL, Python, SQL, PostgreSQL, Airflow

## Sports Season Prediction Model

Problem it solves: fans and analysts want to estimate team outcomes from past results. Open sports statistics let you build a small model without any private data.

Weekend version: use one season to predict a simple outcome, such as win or loss, with one basic model and report accuracy. Two-to-four-week version: engineer features, split data by time rather than randomly, and compare against a simple baseline. Capstone version: build a documented pipeline, test several models and write about the limits of predicting human events.

What to deliver: a notebook, an evaluation table written as sentences or a short list, and a plain explanation of what the model learned. Credit the data provider.

Common mistake: leaking future information into training, for example using the final standings to predict a mid-season game. Split by time and explain the split. Also state the predictions you could not make well, since a model that is honest about its weak spots is more credible than one claiming near-perfect accuracy on sports, which are noisy by nature.

Skills shown: Machine Learning, scikit-learn, Pandas, Python, Data Analysis

## Messy Records Cleaning Case Study

Problem it solves: real data is inconsistent, and employers value people who can fix it. You take a public dataset with typos, duplicate entries and mixed formats and turn it into something reliable.

Weekend version: clean one column, such as inconsistent date formats, and show a before and after. Two-to-four-week version: clean the whole table, merge duplicates with documented rules and produce a short quality report. Capstone version: build a repeatable cleaning script with tests, plus a data dictionary for future users.

What to deliver: the raw file, the cleaned file, your script, and a log of every rule you applied and how many rows each rule changed.

Common mistake: deleting rows that look odd without checking them. Document each removal so a reader can judge whether you changed the answer. A short "what I would ask the data owner" list, covering unclear codes or suspicious values, shows the kind of judgment employers look for when data cannot be fixed by code alone.

Skills shown: Data Analysis, Pandas, SQL, Python, ETL
