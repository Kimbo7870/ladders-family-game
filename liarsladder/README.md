# Ladder Game

Ladder Game is a local-network multiplayer party game for a TV and phones on the same WiFi network. The TV shows a snakes-and-ladders board while each player uses their phone as a private controller. Players spin, bluff about their number, challenge each other, answer quizzes, and spend power-up badges between rounds.

## How To Play

Each round has three phases: Spin, Quiz, and Power-up. During the Spin phase, players act in join order, privately spin a number, then claim any number from 1 to 6. Extra Slot badges widen the truth-set, so a claim can be truthful even when it is not the real spin.

Other players can challenge a claim during the 10-second challenge window. The winning side of a challenge gets one badge. The losing side goes Back N, where N is randomly 1 through 10.

Landing on quiz squares queues trivia. Correct quiz answers award two badges, wrong answers cause Back N, and abstaining has no effect. After quizzes, players may use badges in the Power-up phase; press Done with no staged badges to skip.

## Setup

Install Node.js 18 or newer, then run:

```sh
npm install
npm start
```

The server prints two URLs:

```text
TV view:     http://<local-ip>:3000/
Player view: http://<local-ip>:3000/play
```

Open the TV view on the shared screen. Players scan the QR code or open the Player view on phones connected to the same WiFi network.

## Settings

The TV lobby has the win condition selector:

- Must land exactly on 100, the default, with overshoot bounce-back
- Land on or pass 100

The TV settings menu controls Auto vs Manual quiz mode and reset. Reset clears the whole game and invalidates all phone player IDs, so phones must rejoin from scratch.

During the lobby, the TV settings menu also includes a board generator. You can set snake count, ladder count, placement distribution, and max movement distance, then press Generate Board as many times as you want before starting.

## Quizzes And Media

Quiz data lives in `quizzes/`. See `QUIZ_SCHEMA.md` for each JSON format. Image files should go in `media/images/`, and audio files should go in `media/audio/`. Paths in quiz JSON are relative to the project root, for example `media/images/movie_001.svg`.

The project includes one placeholder question per quiz type and placeholder media so it runs immediately. Missing media is shown as "Media not found" instead of crashing.
