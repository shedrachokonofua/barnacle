# Feedback: Tidepool · Overview
http://127.0.0.1:8888/demo.html
2026-12-05T05:29:02.369Z · 1440×900 · Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.0.0 Safari/537.36

Overview page pass before the Q1 launch. AOV bug is the blocker.

## 1. Bug (box)
Avg. order shows $NaN after "Refresh data"
- Target: `#aov` "$NaN"

## 2. Bug (arrow)
Failed orders need a retry action
- Target: `section[data-testid="recent-orders"] > table > tbody > tr:nth-of-type(4) > td:nth-of-type(4)` "Failed"

## 3. Bug (pen)
Label the peak (Black Friday)
- Target: `div[data-testid="revenue-chart"] > svg > path:nth-of-type(1)`

## 4. Bug (element)
Export throws (see errors)
- Target: `#export` "Export CSV"

---
1 errors · 1 console errors · 1 failed requests
- error: Uncaught TypeError: Cannot read properties of undefined (reading 'rows')
- GET http://127.0.0.1:8888/api/metrics?range=30d&token=%5Bredacted%5D → 404