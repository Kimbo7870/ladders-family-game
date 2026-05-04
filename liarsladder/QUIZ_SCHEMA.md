# Ladder Game Quiz Schema

Each file in `quizzes/` contains a top-level JSON array. File paths are relative to the project root. The app supports UTF-8 answer strings, including Korean answers, by comparing against the list exactly after trimming and case-folding.

Runtime `played` values are reset when the server starts or the TV admin resets the game.

## Common Fields

```json
{
  "id": "country_001",
  "category": "Country",
  "question": "Guess the country",
  "timer": 15,
  "acceptable_answers": ["South Korea", "Korea", "한국", "대한민국"],
  "played": false
}
```

## Country

File: `quizzes/country.json`

```json
{
  "id": "country_001",
  "category": "Country",
  "question": "Guess the country",
  "timer": 15,
  "images": {
    "top": "media/images/country_001_top.svg",
    "bottom_left": "media/images/country_001_bl.svg",
    "bottom_right": "media/images/country_001_br.svg"
  },
  "acceptable_answers": ["South Korea", "Korea", "한국", "대한민국"],
  "played": false
}
```

## Puzzle

File: `quizzes/puzzle.json`

```json
{
  "id": "puzzle_001",
  "category": "Puzzle",
  "question": "Solve the puzzle",
  "timer": 45,
  "image": "media/images/puzzle_001.svg",
  "acceptable_answers": ["42", "forty-two"],
  "played": false
}
```

## Song

File: `quizzes/song.json`

```json
{
  "id": "song_001",
  "category": "Song",
  "question": "Guess the song",
  "timer": 15,
  "instruction": "The song edit will be chosen when the game starts. Guess the song.",
  "subtype": "edited",
  "name": "Everybody Wants to Rule the World",
  "artist": "Tears for Fears",
  "path": "media/audio/song_001.wav",
  "start_percent_min": 5,
  "start_percent_max": 75,
  "acceptable_answers": ["Everybody Wants to Rule the World", "Rule the World"],
  "played": false
}
```

Subtypes you can put in JSON: `standard`, `instrumental`, `custom_mix`, `edited`.

`standard`, `instrumental`, and `custom_mix` play the provided audio normally. `edited` is resolved once when quiz data loads to one of: `sample`, `slowed`, `reversed`, `sped_up`, `extra_slow`, or `extra_fast`. The app also updates the instruction text for that resolved edit.

## Movie-Image

File: `quizzes/movie_image.json`

```json
{
  "id": "movie_image_001",
  "category": "Movie-Image",
  "question": "Guess the movie",
  "timer": 15,
  "image": "media/images/movie_001.svg",
  "acceptable_answers": ["Inception", "인셉션"],
  "played": false
}
```

## Movie-Audio

File: `quizzes/movie_audio.json`

```json
{
  "id": "movie_audio_001",
  "category": "Movie-Audio",
  "question": "Guess the movie",
  "timer": 15,
  "instruction": "Listen to the audio sample, guess the movie",
  "path": "media/audio/movie_001.wav",
  "start_seconds": 30,
  "play_length_seconds": 15,
  "acceptable_answers": ["Inception", "인셉션"],
  "played": false
}
```

## Movie-Info

File: `quizzes/movie_info.json`

```json
{
  "id": "movie_info_001",
  "category": "Movie-Info",
  "question": "Guess the movie",
  "timer": 30,
  "year": "2010",
  "main_actors": "Leonardo DiCaprio, Joseph Gordon-Levitt",
  "director": "Christopher Nolan",
  "imdb_score": "8.8",
  "acceptable_answers": ["Inception", "인셉션"],
  "played": false
}
```

The TV randomly hides one or two info fields during play.

## 50/50

File: `quizzes/fifty_fifty.json`

```json
{
  "id": "fifty_fifty_001",
  "category": "50/50",
  "question": "Is the E4 square in chess black or white?",
  "timer": 15,
  "options": ["Black", "White"],
  "acceptable_answer": "White",
  "played": false
}
```

## Multiple Choice

File: `quizzes/multiple_choice.json`

```json
{
  "id": "multiple_choice_001",
  "category": "Multiple Choice",
  "question": "What year did World War II end?",
  "timer": 20,
  "options": ["1942", "1945", "1948", "1950"],
  "acceptable_answer": "1945",
  "played": false
}
```

## Adding Questions

Add a new object to the correct JSON array, keep `id` unique within that file, place images under `media/images/`, and place audio under `media/audio/`. Use `acceptable_answers` for open-ended quizzes and `acceptable_answer` for choice quizzes.
