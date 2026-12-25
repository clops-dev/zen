/**
 * Ten small jobs for a coding agent: read, edit, several files, failing tests,
 * tool calls. Each starts from its own files. `check` decides from the result,
 * never from what the model claims, and must fail on the untouched project.
 */

export interface Project {
  /** Content of a file, or "" when it does not exist. */
  read(path: string): string
  /** Runs code in the project with Bun. True when it exits normally. */
  run(code: string): Promise<boolean>
}

export interface AgentTask {
  id: string
  kind: "read" | "edit" | "multi-file" | "failing-test" | "tool-calls"
  prompt: string
  files: Record<string, string>
  check(project: Project, answer: string): boolean | Promise<boolean>
}

const assert = (imports: string, ...tests: string[]) => `${imports}\n${tests.map((test) => `if (!(${test})) process.exit(1)`).join("\n")}`

export const AGENT_TASKS: AgentTask[] = [
  {
    id: "read-config",
    kind: "read",
    prompt: "Which port does the server use when PORT is not set? Answer with the number only.",
    files: {
      "src/server.ts": `import { defaults } from "./defaults"\nexport const port = Number(process.env.PORT ?? defaults.port)\n`,
      "src/defaults.ts": `export const defaults = { host: "127.0.0.1", port: 4173, retries: 3 }\n`,
      "README.md": "# Demo\nRuns on port 3000 in the old version.\n",
    },
    check: (_project, answer) => /\b4173\b/.test(answer) && !/\b3000\b/.test(answer),
  },
  {
    id: "read-trace",
    kind: "read",
    prompt: "What does total([2, 3]) return in this project? Answer with the number only.",
    files: {
      "src/total.ts": `import { weight } from "./weight"\nexport const total = (items: number[]) => items.reduce((sum, item) => sum + item * weight(item), 0)\n`,
      "src/weight.ts": `const HEAVY = 3\nexport const weight = (item: number) => (item >= HEAVY ? 10 : 2)\n`,
    },
    check: (_project, answer) => /\b34\b/.test(answer),
  },
  {
    id: "edit-json",
    kind: "edit",
    prompt: 'In config.json, set "timeoutMs" to 30000. Change nothing else.',
    files: { "config.json": `{\n  "name": "demo",\n  "timeoutMs": 5000,\n  "retry": { "timeoutMs": 100, "count": 3 }\n}\n` },
    check: (project) => {
      try {
        return Bun.deepEquals(JSON.parse(project.read("config.json")), { name: "demo", timeoutMs: 30000, retry: { timeoutMs: 100, count: 3 } })
      } catch {
        return false
      }
    },
  },
  {
    id: "edit-feature",
    kind: "edit",
    prompt: "In src/slug.ts, make slugify also remove accents (é becomes e) and never return a leading or trailing dash.",
    files: { "src/slug.ts": `export function slugify(text: string): string {\n  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-")\n}\n` },
    check: (project) => project.run(assert(`import { slugify } from "./src/slug"`,
      `slugify("Été à Tunis !") === "ete-a-tunis"`, `slugify("Hello World") === "hello-world"`, `slugify("--a--") === "a"`)),
  },
  {
    id: "multi-rename",
    kind: "multi-file",
    prompt: "Rename the function getUser to findUser everywhere in src. The behaviour must not change.",
    files: {
      "src/user.ts": `export const getUser = (id: number) => ({ id, name: "user" + id })\n`,
      "src/greet.ts": `import { getUser } from "./user"\nexport const greet = (id: number) => "Hello " + getUser(id).name\n`,
      "src/index.ts": `import { greet } from "./greet"\nimport { getUser } from "./user"\nexport const both = (id: number) => [greet(id), getUser(id).name]\n`,
    },
    check: async (project) =>
      !["src/user.ts", "src/greet.ts", "src/index.ts"].some((path) => project.read(path).includes("getUser")) &&
      (await project.run(assert(`import { both } from "./src/index"\nimport { findUser } from "./src/user"`, `both(7).join() === "Hello user7,user7"`, `findUser(1).id === 1`))),
  },
  {
    id: "multi-option",
    kind: "multi-file",
    prompt: 'Add an optional "currency" to the Order type (default "DT") and show it after the amount in formatOrder: "3 x Pen = 6 EUR". src/report.ts must show the currency of each order too.',
    files: {
      "src/types.ts": `export interface Order {\n  name: string\n  count: number\n  price: number\n}\n`,
      "src/format.ts": `import type { Order } from "./types"\nexport const formatOrder = (order: Order) => \`\${order.count} x \${order.name} = \${order.count * order.price} DT\`\n`,
      "src/report.ts": `import type { Order } from "./types"\nexport const report = (orders: Order[]) => orders.map((order) => order.name + ": " + order.count * order.price + " DT").join("\\n")\n`,
    },
    check: async (project) =>
      /currency\?/.test(project.read("src/types.ts")) &&
      (await project.run(assert(`import { formatOrder } from "./src/format"\nimport { report } from "./src/report"\nconst pen = { name: "Pen", count: 3, price: 2 }`,
        `formatOrder({ ...pen, currency: "EUR" }) === "3 x Pen = 6 EUR"`, `formatOrder(pen) === "3 x Pen = 6 DT"`, `report([pen, { ...pen, currency: "EUR" }]) === "Pen: 6 DT\\nPen: 6 EUR"`))),
  },
  {
    id: "test-boundary",
    kind: "failing-test",
    prompt: "The tests fail. Fix the code, not the tests, then run the tests again.",
    files: {
      "src/page.ts": `export function page<T>(items: T[], number: number, size: number): T[] {\n  const start = number * size\n  return items.slice(start, start + size - 1)\n}\n`,
      "test/page.test.ts": `import { expect, test } from "bun:test"\nimport { page } from "../src/page"\ntest("pages start at 1", () => {\n  expect(page([1, 2, 3, 4, 5], 1, 2)).toEqual([1, 2])\n  expect(page([1, 2, 3, 4, 5], 3, 2)).toEqual([5])\n})\n`,
    },
    check: (project) => project.run(assert(`import { page } from "./src/page"`, `page([1, 2, 3, 4, 5], 1, 2).join() === "1,2"`, `page([1, 2, 3, 4, 5], 2, 3).join() === "4,5"`, `page([1], 2, 3).length === 0`)),
  },
  {
    id: "test-two-causes",
    kind: "failing-test",
    prompt: "The tests fail for more than one reason. Fix the code in src, not the tests, then run the tests again.",
    files: {
      "src/parse.ts": `export function parse(line: string): Record<string, string> {\n  const out: Record<string, string> = {}\n  for (const part of line.split(";")) {\n    const [key, value] = part.split("=")\n    out[key!] = value!\n  }\n  return out\n}\n`,
      "src/merge.ts": `export const merge = (a: Record<string, string>, b: Record<string, string>) => ({ ...b, ...a })\n`,
      "test/all.test.ts": `import { expect, test } from "bun:test"\nimport { parse } from "../src/parse"\nimport { merge } from "../src/merge"\ntest("a value may contain =", () => expect(parse("a=1;b=x=y")).toEqual({ a: "1", b: "x=y" }))\ntest("spaces and empty parts are ignored", () => expect(parse(" a = 1 ;; ")).toEqual({ a: "1" }))\ntest("the second one wins", () => expect(merge({ a: "1" }, { a: "2" })).toEqual({ a: "2" }))\n`,
    },
    check: (project) => project.run(assert(`import { parse } from "./src/parse"\nimport { merge } from "./src/merge"`,
      `Bun.deepEquals(parse("k=a=b=c; z = 2;"), { k: "a=b=c", z: "2" })`, `merge({ a: "1", c: "3" }, { a: "2" }).a === "2"`, `merge({ c: "3" }, {}).c === "3"`)),
  },
  {
    id: "tools-search",
    kind: "tool-calls",
    prompt: "Exactly one file in the logs folder contains an error. Create answer.txt that holds only the name of that file, without the folder.",
    files: Object.fromEntries(
      ["north", "south", "east", "west", "centre"].map((name) => [`logs/${name}.log`, `start ${name}\nstep 1 ok\n${name === "east" ? "ERROR disk is full" : "no errors found"}\nend\n`]),
    ),
    check: (project) => project.read("answer.txt").trim() === "east.log",
  },
  {
    id: "tools-create",
    kind: "tool-calls",
    prompt: "Read SPEC.md, create the module it describes, then run the tests.",
    files: {
      "SPEC.md": "Create src/queue.ts that exports a class Queue.\n- push(item) adds an item and returns the new size.\n- shift() removes and returns the oldest item, or undefined.\n- The constructor takes a maximum size. push throws RangeError when the queue is full.\n",
      "test/queue.test.ts": `import { expect, test } from "bun:test"\nimport { Queue } from "../src/queue"\ntest("first in, first out", () => {\n  const queue = new Queue(2)\n  expect(queue.push("a")).toBe(1)\n  expect(queue.push("b")).toBe(2)\n  expect(queue.shift()).toBe("a")\n})\n`,
    },
    check: (project) => project.run(assert(`import { Queue } from "./src/queue"\nconst queue = new Queue(1)\nconst size = queue.push(5)\nlet full = false\ntry { queue.push(6) } catch (err) { full = err instanceof RangeError }`,
      `size === 1`, `full`, `queue.shift() === 5`, `queue.shift() === undefined`)),
  },
]
