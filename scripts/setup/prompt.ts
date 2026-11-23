// Questions setup asks on the terminal. Injected, so tests answer them.
import { createInterface } from "node:readline";

export interface Prompter {
  ask(question: string): Promise<string>;
  /** Like ask, but the answer is not echoed (for the owner key). */
  askSecret(question: string): Promise<string>;
}

function readLine(question: string) {
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer.trim());
    });
    rl.on("close", () => {
      if (!answered) resolve("");
    });
  });
}

/** Reads a line with echo off. Falls back to a plain line when stdin is not a terminal (piped input). */
function readSecret(question: string) {
  const stdin = process.stdin;
  if (!stdin.isTTY) return readLine(question);
  return new Promise<string>((resolve, reject) => {
    process.stdout.write(question);
    let value = "";
    const finish = (error?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n" || char === "\u0004") return finish();
        if (char === "\u0003") return finish(new Error("Cancelled"));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

export const terminalPrompter: Prompter = { ask: readLine, askSecret: readSecret };
