import { product } from "./product.ts";

/**
 * T3 Code's name in the app's own text and what stands there instead. Builds apply this to the
 * source as they read it (see buildPlugin.ts), so upstream's strings need no edits.
 *
 * Names in code stay: `T3_HOME`, `T3.workflow`, `T3-Captured-At`, `com.t3tools`. So does T3 Chat,
 * which is another product.
 */
const NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  // The label of a color theme.
  [/(label: ?")T3 Chat"/g, `$1Rose"`],
  [/\bT3(?: |-|%20)Code\b/g, product.name],
  [/\bT3 Tools\b/g, product.name],
  [/(?<![\w.$!%-])T3(?! Chat\b|\.\w|: ?\{|[\w%=(]|-(?:Head|Captured|INSIGHT)\b)/g, product.name],
];

const COMMANDS =
  "app|auth|browser|connect|environment|feedback|mcp|pair|project|serve|service|status|thread|triage|up|update|usage|workflow";
const COMMAND = [
  new RegExp(
    String.raw`(?<![\w./@~$#-])(sudo )?(?:npx )?t3(?= (?:${COMMANDS}|command|launcher|at|(?:to|on) (?:your )?PATH)\b| --)`,
    "g",
  ),
  // On its own, where the sentence makes clear that it is the command.
  /(?<=`)()t3(?=\\?`)/g,
  /(?<=\b(?:[Ii]nstall|[Rr]emove) )()t3(?![\w./@])/g,
  /(?<=\bchildren: ?")()t3(?=")/g,
];

/** Where people get this app. T3 Code's command line has its own installer, which stays. */
const DOWNLOAD: readonly [RegExp, string] = [
  /https:\/\/t3\.codes\/download\b(?:\?channel=nightly)?/g,
  `${product.repositoryUrl}/releases`,
];
const LINKS: ReadonlyArray<readonly [RegExp, string]> = [
  DOWNLOAD,
  [
    /https:\/\/t3\.codes\/terms-of-service#liability/g,
    `${product.repositoryUrl}/blob/main/LICENSE`,
  ],
  [/https:\/\/t3\.codes\/docs\/([a-z-]+)/g, `${product.repositoryUrl}/blob/main/docs/user/$1.md`],
  [/\bpingdotgg\/t3code\b/g, new URL(product.repositoryUrl).pathname.slice(1)],
];

const apply = (text: string, rules: ReadonlyArray<readonly [RegExp, string]>) =>
  rules.reduce((result, [from, to]) => result.replace(from, to), text);

export const rebrandNames = (text: string) => apply(text, [...NAMES, DOWNLOAD]);
export const rebrandCommands = (text: string) =>
  apply(
    text,
    COMMAND.map((rule) => [rule, `$1${product.command}`]),
  );
export const rebrandLinks = (text: string) => apply(text, LINKS);

export const rebrand = (text: string) => rebrandLinks(rebrandCommands(rebrandNames(text)));

/** Translators put the command where the sentence wants it, so English decides if it is there. */
export const rebrandTranslation = (translated: string, english: string) => {
  const text = rebrand(translated);
  return rebrandCommands(english) === english
    ? text
    : text.replace(/(?<![\w./@~$#-])(sudo )?(?:npx )?t3(?![\w./])/g, `$1${product.command}`);
};
