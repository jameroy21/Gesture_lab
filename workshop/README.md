# The Workshop

A five act interactive portfolio for Jame Roy, in one HTML file. Scan the data, pull it apart, find the insight, build the machine, light the core.

## The plan

| Act | Viewer does | What it means |
| --- | --- | --- |
| 1. Scan | Taps Scan Model, drags to rotate | The model is my data |
| 2. Pull It Apart | Taps three layers away | Cleaning the data |
| 3. Discovery | Reads the finding, taps Hardware Mode | The hidden structure is my insight |
| 4. Hardware Mode | Places five parts, levels the coil | Building something real |
| 5. New Core | Taps Ignite the Core, then a project | The core powers my portfolio |

## The agents

Four agents in `.claude/agents` keep changes on brief. Claude Code finds them when it runs in this repo. Use them in this order:

1. `workshop-director` plans the change and guards the story.
2. `workshop-writer` writes the words.
3. `workshop-builder` writes the code.
4. `workshop-tester` plays it through and reports.

Example: "Use the workshop agents to swap one project for a new one."

## The facts

Only these may appear on screen. Update this list first when something new is true.

- Jame Roy, BI and Data Analyst.
- Clear Price is a discount calculator app.
- The sleep model predicts depression risk from sleep signals at 72 percent accuracy.
- The reporting work uses Power BI, SQL and Python.

## Run it on a phone

Once this is on `main`, open `https://jameroy21.github.io/Gesture_lab/workshop/`. Or send `index.html` to the phone and open it in the browser. It needs no network.

## Change the words and projects

Open `index.html` and find `EDIT HERE` near the top of the script.

- `PROJECTS` holds the project nodes. Each has a name and two lines. The layout has three places, so swap projects rather than adding a fourth.
- `LINES` holds everything the assistant says. Keep each line under fifteen words.

## Check it

`node workshop/check.js` plays the whole thing on five screen sizes and needs Playwright. Add a folder to save screenshots, then size names to run fewer: `node workshop/check.js shots phone,desktop`.
