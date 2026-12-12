# Pilot support and recovery owner (KF-348)

**The owner, coverage window and contact are not decided and are not invented here.** Fill the card before the pilot; the app already prints these in the Emergency pack when the event's essentials are filled in (keys `support_owner` and `emergency`).

## Card (copy into the event's essentials and onto paper)

```
Event:
Support and fallback owner (name):           <owner to name>
How to reach them during the show:           <owner to name>
Coverage window (from / to, time zone):      <owner to name>
Deputy:                                      <owner to name>
Who may decide to switch to the fallback:    <owner to name>
Fallback in one sentence:                    <owner to write>
```

## How an operator gets help

1. Use the runbook for what is on screen (`docs/runbooks/OPERATING-RUNBOOKS.md`).
2. If the runbook does not settle it, call the support owner on the card. Say: which screen, what it says (read the line aloud), and what you already tried.
3. Do not retry a command whose outcome is unknown until you have used its Check button.

## Decision rights

| Decision | Who | Notes |
|---|---|---|
| Switch to the paper fallback | The person named on the card (default: the event owner) | The app cannot decide this; it only stops commands when it cannot confirm the show |
| Take control from another operator | The operator, after Ask, or the event owner | Take over is recorded |
| Revoke a display link | Event owner | Takes effect on that display's next update |
| Apply or roll back a database change | Not in the pilot window | See `docs/verification/ROLLOUT-AND-ROLLBACK.md` |

## Support log (for KF-004 "support effort")

| Time | Who asked | Screen | What it said | Runbook used | Minutes | Fixed how |
|---|---|---|---|---|---|---|
