import { describe, it } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "./expect.ts";
import { deploysQuery, fetchGitHub, findGh, parseDeploys, parsePulls, PULLS_QUERY, type GhRunner } from "../src/main/github.ts";

const openPr = (n: number, extra: Record<string, unknown> = {}) => ({
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/o/r/pull/${n}`,
  isDraft: false,
  createdAt: "2026-01-15T10:00:00Z",
  updatedAt: "2026-01-15T12:00:00Z",
  mergeable: "MERGEABLE",
  repository: { nameWithOwner: "o/r" },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
  ...extra,
});

describe("pull requests from GitHub", () => {
  it("reads checks, conflicts and drafts, and skips anything malformed", () => {
    const { pulls, merges } = parsePulls({
      data: {
        open: {
          nodes: [
            openPr(1),
            openPr(2, { commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }),
            openPr(3, { mergeable: "CONFLICTING", commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }),
            openPr(4, { commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] }, isDraft: true }),
            { number: "oops" },
            {},
          ],
        },
        merged: {
          nodes: [
            {
              number: 9,
              title: "Merged",
              url: "https://github.com/o/r/pull/9",
              mergedAt: "2026-01-15T11:00:00Z",
              repository: { nameWithOwner: "o/r" },
            },
          ],
        },
      },
    });
    expect(pulls.map((p) => `${p.number}:${p.checks}:${p.conflicts}:${p.draft}`)).toEqual([
      "1:passing:false:false",
      "2:failing:false:false",
      "3:none:true:false",
      "4:pending:false:true",
    ]);
    expect(merges).toHaveLength(1);
  });

  it("counts a deployment that went live, including one a newer deployment has since replaced", () => {
    const deploys = parseDeploys(
      {
        data: {
          r0: {
            nameWithOwner: "o/r",
            url: "https://github.com/o/r",
            deployments: {
              nodes: [
                {
                  environment: "production",
                  createdAt: "2026-01-14T10:00:00Z",
                  commitOid: "aaaaaaaaa",
                  latestStatus: { state: "INACTIVE" },
                },
                {
                  environment: "production",
                  createdAt: "2026-01-15T10:00:00Z",
                  commitOid: "bbbbbbbbb",
                  latestStatus: { state: "INACTIVE" },
                },
                { environment: "preview", createdAt: "2026-01-15T11:00:00Z", commitOid: "ccccccccc", latestStatus: { state: "FAILURE" } },
                {
                  environment: "production",
                  createdAt: "2026-01-15T12:00:00Z",
                  commitOid: "ddddddddd",
                  latestStatus: { state: "SUCCESS", environmentUrl: "https://site.example" },
                },
              ],
            },
          },
        },
      },
      "2026-01-15T00:00:00Z",
    );
    expect(deploys.map((d) => `${d.sha}:${d.url}`)).toEqual(["bbbbbbb:https://github.com/o/r/deployments", "ddddddd:https://site.example"]);
  });

  it("passes repository names as variables and drops anything that isn't a plain owner/name", () => {
    const q = deploysQuery(["o/r", 'evil/x") { y }', "a/b/c", "a.b/c-d"]);
    expect(q.vars).toEqual(["-f", "o0=o", "-f", "n0=r", "-f", "o1=a.b", "-f", "n1=c-d"]);
    expect(q.query.includes("evil")).toBe(false);
  });

  it("only ever sends read queries", () => {
    expect(/mutation/i.test(PULLS_QUERY)).toBe(false);
    expect(/mutation/i.test(deploysQuery(["o/r"]).query)).toBe(false);
  });

  it("reads pull requests, then deployments for the repositories involved", async () => {
    const calls: string[][] = [];
    const gh: GhRunner = async (args) => {
      calls.push([...args]);
      if (args.some((a) => a.startsWith("query=query($open")))
        return JSON.stringify({ data: { open: { nodes: [openPr(1)] }, merged: { nodes: [] } } });
      return JSON.stringify({ data: { r0: { nameWithOwner: "o/r", url: "https://github.com/o/r", deployments: { nodes: [] } } } });
    };
    const r = await fetchGitHub(gh, "2026-01-15T08:00:00.000Z");
    expect(r.pulls).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.includes("merged=is:pr is:merged author:@me merged:>=2026-01-15T08:00:00Z")).toBe(true);
    expect(calls.every((c) => c[0] === "api" && c[1] === "graphql")).toBe(true);
  });

  it("finds gh where Homebrew or the installer put it", () => {
    const dir = mkdtempSync(join(tmpdir(), "la-gh-"));
    writeFileSync(join(dir, "gh"), "");
    expect(findGh([join(dir, "missing"), join(dir, "gh")])).toBe(join(dir, "gh"));
    expect(findGh([join(dir, "missing")])).toBe(undefined);
  });
});
