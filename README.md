# One Word Off

![Three secret cards fan out. Two say BRANCH. The third flips over to reveal FORK.](docs/card-reveal.gif)

Your word is **idli**. Sam says **“steamed.”** Jo says **“crispy.”** Did someone get dosa instead?

**One Word Off** is a social deduction game for **up to 10 players**. Each person plays on their phone, with a browser and a display name. Choose from everyday themes with familiar Indian English words or play with a work theme.

## Pull up a seat

1. One player chooses **Create Room** and picks a word theme.
2. Everyone else opens the invite link or chooses **Join Room** and enters the twelve-character room code.
3. Once enough players have joined, anyone in the room can tap **Start game**. The game chooses its mode from the number of players in the room at that moment. Keep your phone to yourself for the reveal.

Choose **Random** to mix word pairs from all the everyday themes.

A player who joins with the host’s exact display name becomes a co-host. Hosts can use **Manage players** to remove players. Only the primary host can remove a co-host.

Players can join an active room if there’s space. They can use room chat right away and join the next round when a table has a seat. During the tournament final or when no table can take another player, they can chat and wait for the next game.

Players leave immediately when they exit. A seat is also freed after about two minutes without a connection. If the table lead leaves, another player takes over. If the imposter leaves before results, the game skips that round without awarding points.

| Mode | Players | What you play |
| --- | ---: | --- |
| Quick Game | 3–6 | One table, five rounds, one leaderboard. |
| Office Tournament | 7–10 | Parallel five-round qualifiers, then a five-round final with fresh words and scores reset to zero. |

## Play a round

**Reveal your word.** Most players see the same word. One gets a related word from the same pack. Everyone sees the same kind of card, so even the imposter has to read the room.

**Drop a clue.** Type a short hint and lock it in. The table lead taps **Reveal clues** when the table is ready. Every clue appears together.

**Discuss the clues.** Open **Chat** in the bottom-right corner to compare clues with everyone in the room. Rooms share a budget of 93 messages in Quick Game or 156 in Office Tournament. An unread bubble appears when someone sends a message while chat is closed. The table lead taps **Start voting** after discussion.

**Cast your vote.** Pick the player you think got the odd word. The table lead taps **End voting** to reveal both words, the imposter, and the tally. The game advances after five seconds.

| When the votes are in | Who scores? |
| --- | --- |
| The imposter gets more votes than any other player | Every other player earns **20 points**, including anyone who guessed wrong. |
| Someone else leads, the lead is tied, or nobody votes | The imposter earns **60 points**. |

After round five, the leaderboard opens automatically. Highest score wins, and tied scores share a rank. Chat clears when the game finishes or the room closes.

<details>
<summary><strong>How tournament tables advance</strong></summary>

Each table lead reveals clues and opens and ends voting. The final starts after both tables finish qualifying. The top two players from each table advance. A random order drawn before play breaks ties at the qualifying cutoff.

</details>

## Host it yourself

From the project directory, run the game with **Node.js 20 or later**. The server and browser client use built-in features and need no package installation.

```sh
npm start
```

Open `http://localhost:3000` on the host computer. On phones connected to the same trusted network, open the host’s LAN address and port, for example `http://192.168.1.42:3000`. Use your computer’s actual IP address. Open that address on the host as well if you want **Copy invite link** to produce a link the phones can reach.

For remote teams, run one Node.js instance at a shared HTTPS address. The server listens on all interfaces and uses port `3000` by default. Set `PORT` to choose another port. Rooms expire after two hours of inactivity or a server restart when running in memory. For Vercel deployments, connect **Upstash Redis** in Vercel Storage (`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` and `KV_REST_API_TOKEN`) so rooms persist across serverless instances.

## Inside the deck

- [Word packs](packs.js) holds the themed packs and their word pairs.
- [Game rules](game.js) handles private words, locked votes, scoring, and tournament progression.
- [Browser client](public/app.js) and [styles](public/style.css) run the mobile screens, card reveals, and reduced-motion support.
- [Game tests](test/game.test.js) cover the three-player minimum, five-round matches, ties, private submissions, and tournament finals. Run them with `npm test`.
