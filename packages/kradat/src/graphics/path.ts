/** Outlines of shapes. */

import { PdfError } from "../syntax/errors";
import type { ContentWriter } from "./content";
import { type Box, boxAround, type Point } from "./matrix";

/** How far the handles of a curve are from its ends to look like a quarter of a circle */
const CIRCLE = 0.5522847498;

/** Draws outlines with the operators of 8.5.2, which has no arcs. */
export class PathWriter {
  /** The ends of lines, and the handles of curves */
  private readonly points: Point[] = [];

  constructor(private readonly out: ContentWriter) {}

  /** A box that all of it is in. That of a curve can be larger than the curve. */
  get box(): Box {
    return boxAround(this.points);
  }

  move(x: number, y: number): this {
    this.out.op("m", x, y);
    this.points.push({ x, y });

    return this;
  }

  line(x: number, y: number): this {
    this.out.op("l", x, y);
    this.points.push({ x, y });

    return this;
  }

  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    this.out.op("c", x1, y1, x2, y2, x, y);
    this.points.push({ x: x1, y: y1 }, { x: x2, y: y2 }, { x, y });

    return this;
  }

  close(): this {
    this.out.op("h");

    return this;
  }

  rectangle(x: number, y: number, width: number, height: number, radius = 0): this {
    const r = Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2);

    if (!(r > 0)) {
      this.out.op("re", x, y, width, height);
      this.points.push({ x, y }, { x: x + width, y: y + height });

      return this;
    }

    const [right, bottom, k] = [x + width, y + height, r * (1 - CIRCLE)];

    return this.move(x + r, y)
      .line(right - r, y)
      .curve(right - k, y, right, y + k, right, y + r)
      .line(right, bottom - r)
      .curve(right, bottom - k, right - k, bottom, right - r, bottom)
      .line(x + r, bottom)
      .curve(x + k, bottom, x, bottom - k, x, bottom - r)
      .line(x, y + r)
      .curve(x, y + k, x + k, y, x + r, y)
      .close();
  }

  ellipse(x: number, y: number, radiusX: number, radiusY: number): this {
    const [kx, ky] = [radiusX * CIRCLE, radiusY * CIRCLE];

    return this.move(x + radiusX, y)
      .curve(x + radiusX, y + ky, x + kx, y + radiusY, x, y + radiusY)
      .curve(x - kx, y + radiusY, x - radiusX, y + ky, x - radiusX, y)
      .curve(x - radiusX, y - ky, x - kx, y - radiusY, x, y - radiusY)
      .curve(x + kx, y - radiusY, x + radiusX, y - ky, x + radiusX, y)
      .close();
  }

  /** Draw the path of an SVG: https://www.w3.org/TR/SVG11/paths.html */
  svg(path: string): this {
    new SvgPath(path, this).draw();

    return this;
  }
}

/** How many numbers each command takes */
const ARGUMENTS: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};

class SvgPath {
  private pos = 0;
  private x = 0;
  private y = 0;
  /** Where the current outline started */
  private start: Point = { x: 0, y: 0 };
  /** The last handle of the curve before, for commands that go on smoothly */
  private handle: (Point & { kind: "C" | "Q" }) | undefined;

  constructor(
    private readonly text: string,
    private readonly out: PathWriter,
  ) {}

  draw(): void {
    let command = "";

    for (this.skip(); this.pos < this.text.length; this.skip()) {
      const letter = this.text[this.pos];

      if (/[a-z]/i.test(letter)) {
        command = letter;
        this.pos++;
      } else if (!command || command.toUpperCase() === "Z") {
        throw this.error();
      }

      if (
        !(command.toUpperCase() in ARGUMENTS) ||
        (!this.isStarted && command.toUpperCase() !== "M")
      ) {
        throw this.error();
      }

      this.isStarted = true;
      this.run(command);

      // More pairs behind a move are lines
      if (command === "M" || command === "m") {
        command = command === "M" ? "L" : "l";
      }
    }
  }

  private isStarted = false;

  private error(): PdfError {
    return new PdfError(
      "invalid-use",
      `Not a path as in SVG, at position ${this.pos}: ${this.text.slice(this.pos, this.pos + 20)}`,
    );
  }

  private skip(): void {
    while (/[\s,]/.test(this.text[this.pos] ?? "")) {
      this.pos++;
    }
  }

  private number(): number {
    this.skip();

    const number = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/iy;

    number.lastIndex = this.pos;

    const match = number.exec(this.text);

    if (!match) {
      throw this.error();
    }

    this.pos = number.lastIndex;

    return Number(match[0]);
  }

  /** A 0 or 1, which needs no space behind it */
  private flag(): boolean {
    this.skip();

    const digit = this.text[this.pos++];

    if (digit !== "0" && digit !== "1") {
      this.pos--;
      throw this.error();
    }

    return digit === "1";
  }

  private run(letter: string): void {
    const command = letter.toUpperCase();
    const [dx, dy] = letter === command ? [0, 0] : [this.x, this.y];
    const point = (): Point => ({ x: this.number() + dx, y: this.number() + dy });

    switch (command) {
      case "M": {
        const to = point();

        this.out.move(to.x, to.y);
        this.start = to;
        this.moveTo(to);
        break;
      }
      case "Z":
        this.out.close();
        this.moveTo(this.start);
        break;
      case "L":
        this.line(point());
        break;
      case "H":
        this.line({ x: this.number() + dx, y: this.y });
        break;
      case "V":
        this.line({ x: this.x, y: this.number() + dy });
        break;
      case "C":
        this.curve(point(), point(), point());
        break;
      case "S":
        this.curve(this.mirrored("C"), point(), point());
        break;
      case "Q":
        this.quadratic(point(), point());
        break;
      case "T":
        this.quadratic(this.mirrored("Q"), point());
        break;
      case "A": {
        const [radiusX, radiusY, rotation] = [this.number(), this.number(), this.number()];
        const [large, sweep] = [this.flag(), this.flag()];

        this.arc(Math.abs(radiusX), Math.abs(radiusY), rotation, large, sweep, point());
        break;
      }
    }
  }

  private moveTo({ x, y }: Point): void {
    this.x = x;
    this.y = y;
    this.handle = undefined;
  }

  private line(to: Point): void {
    this.out.line(to.x, to.y);
    this.moveTo(to);
  }

  private curve(first: Point, second: Point, to: Point): void {
    this.out.curve(first.x, first.y, second.x, second.y, to.x, to.y);
    this.moveTo(to);
    this.handle = { ...second, kind: "C" };
  }

  /** A curve with one handle, as a curve with two */
  private quadratic(handle: Point, to: Point): void {
    const { x, y } = this;

    this.out.curve(
      x + ((handle.x - x) * 2) / 3,
      y + ((handle.y - y) * 2) / 3,
      to.x + ((handle.x - to.x) * 2) / 3,
      to.y + ((handle.y - to.y) * 2) / 3,
      to.x,
      to.y,
    );
    this.moveTo(to);
    this.handle = { ...handle, kind: "Q" };
  }

  /** The handle on the other side of the current point, or that point itself. */
  private mirrored(kind: "C" | "Q"): Point {
    const { x, y, handle } = this;

    return handle?.kind === kind ? { x: 2 * x - handle.x, y: 2 * y - handle.y } : { x, y };
  }

  /** https://www.w3.org/TR/SVG11/implnote.html#ArcImplementationNotes */
  private arc(
    givenX: number,
    givenY: number,
    rotation: number,
    large: boolean,
    sweep: boolean,
    to: Point,
  ): void {
    const from = { x: this.x, y: this.y };

    if (givenX === 0 || givenY === 0) {
      this.line(to);

      return;
    }

    if (from.x === to.x && from.y === to.y) {
      return;
    }

    const angle = (rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // The middle between both ends is the origin, and the axes are those of the ellipse
    const [halfX, halfY] = [(from.x - to.x) / 2, (from.y - to.y) / 2];
    const [px, py] = [cos * halfX + sin * halfY, cos * halfY - sin * halfX];
    // An ellipse that is too small to reach both ends is made larger
    const scale = Math.max(1, Math.sqrt((px / givenX) ** 2 + (py / givenY) ** 2));
    const [rx, ry] = [givenX * scale, givenY * scale];
    const square = (rx * ry) ** 2 / ((rx * py) ** 2 + (ry * px) ** 2) - 1;
    const factor = Math.sqrt(Math.max(0, square)) * (large === sweep ? -1 : 1);
    const [cx, cy] = [(factor * rx * py) / ry, (-factor * ry * px) / rx];
    const centerX = cos * cx - sin * cy + (from.x + to.x) / 2;
    const centerY = sin * cx + cos * cy + (from.y + to.y) / 2;
    const start = Math.atan2((py - cy) / ry, (px - cx) / rx);
    const end = Math.atan2((-py - cy) / ry, (-px - cx) / rx);
    const full = 2 * Math.PI;
    const turn = sweep
      ? (((end - start) % full) + full) % full
      : -((((start - end) % full) + full) % full);
    const count = Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9);
    const step = turn / count;
    const reach = (4 / 3) * Math.tan(step / 4);
    const place = (x: number, y: number): Point => ({
      x: centerX + cos * rx * x - sin * ry * y,
      y: centerY + sin * rx * x + cos * ry * y,
    });

    for (let i = 0; i < count; i++) {
      const [a, b] = [start + i * step, start + (i + 1) * step];
      const isLast = i === count - 1;

      this.curve(
        place(Math.cos(a) - reach * Math.sin(a), Math.sin(a) + reach * Math.cos(a)),
        place(Math.cos(b) + reach * Math.sin(b), Math.sin(b) - reach * Math.cos(b)),
        isLast ? to : place(Math.cos(b), Math.sin(b)),
      );
    }

    this.handle = undefined;
  }
}
