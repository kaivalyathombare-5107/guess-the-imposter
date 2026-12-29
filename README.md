# One Word Off

A mobile-browser social deduction game for 3–64 colleagues. The host picks a profession or topic, shares a room code, and starts the game. Phones only need a browser and a display name.

## Run

Requires Node.js 20 or later. There are no package dependencies.

```sh
npm start
```

The server listens on all interfaces on port 3000 by default. Set `PORT` to override the port. For play across phones on the same trusted network, open the server computer's LAN address with that port on each phone. For remote teams, deploy a single Node.js instance behind a shared HTTPS address. Rooms live in memory and expire after three hours of inactivity or when the server restarts.

## Rules

Pick Quick Game for 3–8 players, or Office Tournament for 9–64. Each round gives one player a related but different word. Players type a clue, then vote for another player. The host advances each phase manually. At tournament tables without the host, a designated table lead advances the round. A sole plurality catches the imposter and awards every other player 20 points. Otherwise, the imposter earns 60. Tied final scores share a rank.

Tournament qualifiers take place at balanced tables. The top two per table advance when there are two or three tables. With four or more tables, one per table advances. A seed drawn before play breaks ties at the cutoff. The final starts at zero and uses fresh words. Every stage has five rounds.

Run the automated checks with `npm test`.
