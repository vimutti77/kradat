# WebAssembly: when it helps, and how to make it faster

This page is for everybody who changes the code in `scripts/wasm/`. It says when WebAssembly is worth it, how to measure a
change, and what made our compression faster and what did not. It is not on the web site.

The numbers are from January 2027, with an Intel Core i9-12900K, Node.js 24 and Chrome 159.

## When to use WebAssembly

- **Use it for loops over large data**, such as compression, and decoding images. JavaScript needs 1.5 to 5 times as long
  there.
- **Do not use it for the structure of a document**, text or forms. That work reads many small objects, and each step
  between JavaScript and WebAssembly costs time. MuPDF is all WebAssembly: it reads text as fast as Kradat does, but a page
  has to load 3.6 MB for it.
- **Measure the whole task before you write anything.** If a step is a third of the task, a step that is four times as
  fast saves a quarter of the time. This is why JPEG, JPEG 2000 and the hashes are still JavaScript.
- **Node.js and Bun have their own compression.** They never load ours.
- **JavaScript has to do the same**, because a page can forbid WebAssembly. `flate.ts` and `flate.as.ts` return the same
  bytes, and a test compares them. Use only what both languages have: a hash with 64 bits is fast in WebAssembly, but slow
  in JavaScript.

## Find the cause first

Our compression took up to 20 times as long as the one in Bun. The reason was not WebAssembly, but the algorithm: 60 to 80 %
of the time went into the search for repeated bytes.

1. Compile with the names of the functions: add `--debug` to the options in `scripts/wasm/build.ts`.
2. Run `node --cpu-prof` with data that takes some seconds. The profile then shows the time of each function.
3. If another library makes smaller files, look into both files: how many blocks, literals and matches there are, and how
   many bits each of them takes. Our matches of 3 to 5 bytes took 17 bits in photos, and the bytes alone 3 bits each. No
   profile shows that.

## Measure a change

- **Take many kinds of data.** A first version made two photos 6 % smaller. With 18 kinds of data, it made scanned pages
  7 % larger. Use at least photos, screenshots, charts, scanned pages, gradients, fonts, tables, and very small streams.
  Made-up noise is not like any of them.
- **Take the data that Kradat really compresses**, after the filters for PNG, and not the pixels.
- **Measure size and time apart.** Sizes are always the same, so many settings can run at the same time. Times need a quiet
  computer, and the old and the new code in turns in the same process. `bun run bench --against HEAD` does that.
- **Measure the first time and later times.** Engines make code faster while it runs. Many web pages do a task only once. To get a
  new process for each run in Chrome, use a new host name each time, such as `r1.localhost` and `r2.localhost`.
- **Look at the settings next to the one that you choose.** If they are much worse, the setting only fits your data.
- **Test with random data of many sizes**, and compare with `inflateSync()` of Node.js.

## What made compression faster

For images, the compression now takes a quarter to a half of the time of our first version in WebAssembly. Documents with
only text take as long as before.

| Change                                                                              | What it did                                                         |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Find places by four equal bytes, and only the latest place by three                 | Images with much noise: 2 times as fast, the same size              |
| Look at 12 places instead of 64 in data over 128 KB                                 | Photos: 2 times as fast, 1 to 6 % larger                            |
| Remember only 16 places at each end of a long match                                 | Screenshots: 2 times as fast. It also leaves room for better places |
| Take a match only if it saves bits                                                  | Photos and scanned pages: up to 8 % smaller                         |
| Start a new block after 128 KB, if the block has at least 1024 literals and matches | Images with different parts: up to 2 % smaller than with 256 KB     |
| Add up the checksum eight bytes at a time, with multiplications of 64 bits          | Screenshots: a quarter less time                                    |

Two of them were wrong at first, and the tests show why:

- **The middle of a long match:** if a match repeats itself, such as a text of 45 bytes again and again, the nearest place is
  in the middle. So its last period is remembered too.
- **What a match has to save:** the bytes alone say that literals are cheap in scanned pages, and the codes of the block
  before say that they are expensive in photos. Each is right for the other kind of image, so Kradat takes the mean.

## What did not help

- **SIMD** in the checksum: multiplications of 64 bits are as fast, and Safari before 16.4 does not have SIMD.
- **Searching less often** after many literals: no clear gain.
- **Trying the distance of the match before first:** up to 130 % larger images, because a farther match then wins against
  one that is next to it.
- **Remembering all places of long matches that do not repeat themselves:** charts were 13 % larger, because the better places
  were no longer among the first 12.
- **Hashes of five or six bytes:** up to 15 % faster for some photos and nothing for others, for more code in both
  languages.

## What is still open

- Photos still take 1.5 to 5 times as long as in Bun, and are up to 6 % larger. A large gradient is 23 % larger. The next step is probably the cost of
  each single byte, and not the mean of all bytes.
- The compression of Node.js takes 1.5 to 5 times as long as ours for images. Kradat still uses it there. Nobody has decided
  yet if that should change.

## Writing AssemblyScript

- Copy variables of the module into local ones before a long loop. Reading them each time made `inflate()` much slower.
- Read four or eight bytes at once. It works at every address. Zeros behind the data make it safe at the end.
- Numbers without a type are `i32`. Write `usize` for addresses and `u32` for sums.
- The memory never gets smaller. `flate-wasm.ts` starts again with a new one after large data.
- After a change, run `bun scripts/wasm/build.ts`. A test fails if somebody forgets it.
