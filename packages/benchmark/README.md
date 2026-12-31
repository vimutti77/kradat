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

The times are from 29 December 2026, with an Intel Core i9-12900K, Windows 11, Bun 1.5.0, Node.js 24.15.0 and
Chrome 159. The sizes of the code are from 31 December 2026. Less is better. "–" means that a library cannot do it, or only in pieces.

| Bun, in milliseconds           | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.05 |   0.05 |    0.25 |            0.17 |   0.04 |  0.11 |      – |
| Write 10 pages with a font     |   17.9 |   14.6 |    48.3 |            56.3 |   10.8 |  17.6 |      – |
| Draw a table of 1000 cells     |   6.56 |   11.7 |    16.2 |            20.0 |   3.84 |  6.31 |      – |
| Draw a PNG of 512 × 512        |   15.1 |   29.0 |    29.2 |            32.2 |   3.54 |   113 |      – |
| Open 100 pages                 |   0.31 |   0.52 |    2.87 |            2.89 |      – |     – |   0.42 |
| Open 10 pages with a password  |   0.05 |   0.08 |       – |            1.67 |      – |     – |   0.10 |
| Change the title of 100 pages  |   1.21 |   1.94 |    4.20 |            3.59 |      – |     – |      – |
| Merge 10 files of 10 pages     |   2.40 |   2.81 |    6.92 |            7.19 |      – |     – |      – |
| Fill in and flatten 100 fields |   4.24 |   3.21 |    20.8 |            17.3 |      – |     – |      – |
| Read the text of 20 pages      |   18.0 |   35.9 |       – |               – |      – |     – |   17.8 |
| Find a word on 20 pages        |   23.2 |   36.8 |       – |               – |      – |     – |      – |

| Node.js, in milliseconds       | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.12 |   0.03 |    0.27 |            0.15 |   0.06 |  0.18 |      – |
| Write 10 pages with a font     |   17.5 |   11.5 |    62.7 |            73.8 |   12.4 |  15.3 |      – |
| Draw a table of 1000 cells     |   8.01 |   8.08 |    24.1 |            23.3 |   6.75 |  6.46 |      – |
| Draw a PNG of 512 × 512        |   32.7 |   37.8 |    38.3 |            26.5 |   32.2 |   129 |      – |
| Open 100 pages                 |   0.38 |   0.58 |    1.51 |            1.66 |      – |     – |   0.58 |
| Open 10 pages with a password  |   0.07 |   0.10 |       – |            1.45 |      – |     – |   0.16 |
| Change the title of 100 pages  |   1.99 |   2.02 |    3.19 |            2.51 |      – |     – |      – |
| Merge 10 files of 10 pages     |   3.38 |   3.13 |    6.00 |            5.74 |      – |     – |      – |
| Fill in and flatten 100 fields |   5.81 |   3.25 |    23.7 |            17.8 |      – |     – |      – |
| Read the text of 20 pages      |   20.4 |   40.0 |       – |               – |      – |     – |   29.8 |
| Find a word on 20 pages        |   24.9 |   38.3 |       – |               – |      – |     – |      – |

| Chrome, in milliseconds        | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.11 |   0.02 |    0.30 |            0.11 |   0.05 |  0.08 |      – |
| Write 10 pages with a font     |   16.9 |   11.0 |    52.0 |            61.0 |   10.9 |  12.8 |      – |
| Draw a table of 1000 cells     |   7.00 |   7.20 |    13.6 |            15.6 |   5.60 |  4.00 |      – |
| Draw a PNG of 512 × 512        |   43.7 |   50.9 |    35.6 |            25.7 |   25.0 |   112 |      – |
| Open 100 pages                 |   0.35 |   1.33 |    1.15 |            1.27 |      – |     – |   0.88 |
| Open 10 pages with a password  |   0.07 |   0.12 |       – |            1.43 |      – |     – |   0.17 |
| Change the title of 100 pages  |   2.03 |   2.20 |    2.55 |            1.87 |      – |     – |      – |
| Merge 10 files of 10 pages     |   3.30 |   3.35 |    4.55 |            4.35 |      – |     – |      – |
| Fill in and flatten 100 fields |   6.00 |   3.30 |    18.0 |            12.8 |      – |     – |      – |
| Read the text of 20 pages      |   14.6 |   62.6 |       – |               – |      – |     – |   18.7 |
| Find a word on 20 pages        |   17.6 |   36.0 |       – |               – |      – |     – |      – |

| Files, in KB                   | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| Create a file with one line    |   0.86 |   0.91 |    0.88 |            1.05 |   1.29 |  3.15 |      – |
| Write 10 pages with a font     |   28.8 |   31.0 |    27.8 |            30.3 |   34.2 |  36.9 |      – |
| Draw a table of 1000 cells     |   6.62 |    296 |    22.4 |            44.9 |   7.35 |  9.63 |      – |
| Draw a PNG of 512 × 512        |    125 |    234 |     234 |             232 |    247 |   151 |      – |
| Change the title of 100 pages  |    200 |    229 |     202 |             230 |      – |     – |      – |
| Merge 10 files of 10 pages     |    300 |    337 |     303 |             314 |      – |     – |      – |
| Fill in and flatten 100 fields |   26.5 |   28.8 |    38.6 |            43.6 |      – |     – |      – |

| Code for browsers, in KB | Kradat | LibPDF | pdf-lib | @cantoo/pdf-lib | PDFKit | jsPDF | PDF.js |
| ------------------------ | -----: | -----: | ------: | --------------: | -----: | ----: | -----: |
| All of it                |    347 |   1021 |    1176 |             975 |    597 |   412 |   1675 |
| Compressed with gzip     |    130 |    259 |     502 |             399 |    229 |   131 |    504 |
| With all functions       |    383 |    266 |     505 |             403 |    229 |   131 |    505 |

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
- **What an app has to load.** [code-size.ts](src/code-size.ts) bundles the least that writes with a font file. The two
  pdf-libs need another package for that. PDF.js does not write, but shows files.
  Kradat is measured in one file, as it is published. The last row is for an app that uses all that a library has, also
  compressed. If that is not much more, bundlers cannot leave out what an app does not use.

Each library has a process of its own. A case runs for a second first, because engines make code faster while it
runs, and then for at least two seconds. The result is the median.

With `--against`, the old and the new code take turns in the same process. The same code then differed by less than
10 % from itself in every case, so smaller differences are not shown. Between two runs, times can differ by more. So
compare numbers of one run only, and do not read much into small differences between libraries.
