# Benchmark

How long Kradat and other libraries take for the same work. This package is not published.

## Run it

```sh
bun install
bun run bench                              # all libraries, in Bun and Node.js
bun run bench --on Bun,Node.js,Chrome      # also in a browser that is installed
bun run bench --lib kradat,pdf-lib merge   # some libraries, and cases with "merge" in their name
bun run bench --lib kradat                 # only Kradat, with cases that no other library here can do
bun run bench --against HEAD               # what the changes since the last commit do to Kradat
```

A run with everything takes about three minutes in each place. Leave the computer alone meanwhile. On Linux,
`taskset` can keep it on the fast cores of a processor that has slow ones as well. On Windows it does that itself.

## Results

Measured on 29 December 2026 with an Intel Core i9-12900K, Windows 11, Bun 1.5.0, Node.js 24.15.0 and
Chrome 159. Less is better. "–" means that a library cannot do it, or only in pieces.

| Bun, in milliseconds           | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.32 |   0.03 |    0.24 |            0.18 |   0.04 |  0.10 |      – |
| Write 10 pages with a font     |   26.2 |   13.0 |    48.8 |            57.5 |   10.3 |  17.4 |      – |
| Draw a table of 1000 cells     |   10.3 |   11.7 |    17.4 |            20.3 |   4.06 |  5.76 |      – |
| Draw a PNG of 512 × 512        |   34.7 |   29.5 |    30.2 |            31.2 |   3.57 |   211 |      – |
| Open 100 pages                 |   0.22 |   0.54 |    2.89 |            2.94 |      – |     – |   0.46 |
| Open 10 pages with a password  |   0.05 |   0.09 |       – |            1.71 |      – |     – |   0.11 |
| Change the title of 100 pages  |   4.65 |   3.56 |    5.93 |            5.84 |      – |     – |      – |
| Merge 10 files of 10 pages     |   4.99 |   3.22 |    7.16 |            7.51 |      – |     – |      – |
| Fill in and flatten 100 fields |   13.5 |   3.51 |    22.2 |            17.6 |      – |     – |      – |
| Read the text of 20 pages      |   35.0 |   37.5 |       – |               – |      – |     – |   17.5 |
| Find a word on 20 pages        |   47.6 |   38.7 |       – |               – |      – |     – |      – |

| Node.js, in milliseconds       | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.48 |   0.03 |    0.30 |            0.18 |   0.06 |  0.17 |      – |
| Write 10 pages with a font     |   26.7 |   11.7 |    56.8 |            77.4 |   12.7 |  14.7 |      – |
| Draw a table of 1000 cells     |   11.9 |   8.77 |    21.5 |            25.5 |   5.86 |  6.81 |      – |
| Draw a PNG of 512 × 512        |   43.4 |   69.1 |    37.1 |            40.9 |   32.7 |   118 |      – |
| Open 100 pages                 |   0.39 |   0.61 |    1.51 |            2.71 |      – |     – |   0.53 |
| Open 10 pages with a password  |   0.07 |   0.10 |       – |            1.48 |      – |     – |   0.19 |
| Change the title of 100 pages  |   11.7 |   2.59 |    4.53 |            3.37 |      – |     – |      – |
| Merge 10 files of 10 pages     |   10.2 |   3.23 |    6.03 |            7.33 |      – |     – |      – |
| Fill in and flatten 100 fields |   17.9 |   3.40 |    24.1 |            18.9 |      – |     – |      – |
| Read the text of 20 pages      |   50.5 |   38.0 |       – |               – |      – |     – |   33.7 |
| Find a word on 20 pages        |   81.2 |   41.7 |       – |               – |      – |     – |      – |

| Chrome, in milliseconds        | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.60 |   0.02 |    0.24 |            0.10 |   0.05 |  0.08 |      – |
| Write 10 pages with a font     |   25.2 |   11.4 |    52.8 |            62.0 |   11.2 |  12.7 |      – |
| Draw a table of 1000 cells     |   9.90 |   7.60 |    14.4 |            15.6 |   4.90 |  3.95 |      – |
| Draw a PNG of 512 × 512        |   39.2 |   36.9 |    37.1 |            26.4 |   26.0 |   114 |      – |
| Open 100 pages                 |   0.35 |   0.76 |    1.24 |            1.30 |      – |     – |   0.39 |
| Open 10 pages with a password  |   0.10 |   0.12 |       – |            1.45 |      – |     – |   0.13 |
| Change the title of 100 pages  |   18.4 |   2.30 |    2.95 |            2.10 |      – |     – |      – |
| Merge 10 files of 10 pages     |   21.9 |   3.70 |    4.70 |            4.55 |      – |     – |      – |
| Fill in and flatten 100 fields |   27.9 |   3.35 |    18.3 |            13.0 |      – |     – |      – |
| Read the text of 20 pages      |   35.4 |   37.2 |       – |               – |      – |     – |   19.6 |
| Find a word on 20 pages        |   60.4 |   37.3 |       – |               – |      – |     – |      – |

| Files, in KB                   | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.86 |   0.91 |    0.88 |            1.05 |   1.29 |  3.15 |      – |
| Write 10 pages with a font     |   29.6 |   31.0 |    27.8 |            30.3 |   34.2 |  36.9 |      – |
| Draw a table of 1000 cells     |   7.45 |    296 |    22.4 |            44.9 |   7.35 |  9.63 |      – |
| Draw a PNG of 512 × 512        |    127 |    234 |     234 |             232 |    247 |   151 |      – |
| Change the title of 100 pages  |    201 |    229 |     202 |             230 |      – |     – |      – |
| Merge 10 files of 10 pages     |    300 |    337 |     303 |             314 |      – |     – |      – |
| Fill in and flatten 100 fields |   26.5 |   28.8 |    38.7 |            43.6 |      – |     – |      – |

The versions are in [package.json](package.json).

## What is measured

- **The same work.** [tasks.ts](src/libraries/tasks.ts) says what each case has to do. The tests read every file
  with PDF.js, and check that the text, the pages and the pictures are there: `bun run test benchmark`.
- **The same files.** PDFKit makes the documents that are opened, because it cannot open any itself.
- **As fast as each library can.** Compression is on in all of them, and only the letters that are used get into
  the file. The two pdf-libs do not stop for the event loop. If a library can do something faster,
  [tell us](https://github.com/vimutti77/kradat/issues).
- **As an app has it.** In Bun and Node.js, the other libraries are loaded from `node_modules`. In browsers,
  all of them are bundled. Loading a library is not measured.

Each library has a process of its own. A case runs for a second first, because engines make code faster while it
runs, and then for at least two seconds. The result is the median.

With `--against`, the old and the new code take turns in the same process. The same code then differed by less than
10 % from itself in every case, so smaller differences are not shown. Between two runs, times can differ by more. So
compare numbers of one run only, and do not read much into small differences between libraries.
