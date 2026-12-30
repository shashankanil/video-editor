/** Every operation on a project folder. Agents and the UI share it, so locks and history hold for both. */
import {
  type Against,
  type Author,
  type Change,
  type Cut,
  type CutContent,
  type Decision,
  type Difference,
  EMPTY_CONTENT,
  Footage,
  FORMAT_VERSION,
  FrameRate,
  MAIN_CUT,
  type Media,
  Project,
  Proposal,
  Question,
  Version,
} from "@editor/video-contract/project";
import { VideoEditorError } from "@editor/video-contract/rpc";
import {
  type Comparison,
  type CutSummary,
  type CutView,
  type ProjectView,
  RenderJob,
  type RenderRequest,
  type VersionView,
} from "@editor/video-contract/views";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as Compare from "./compare.ts";
import { compositionHtml, frameSize } from "./composition.ts";
import * as Edit from "./edit.ts";
import * as MediaTools from "./mediaTools.ts";
import * as RenderBrowser from "./RenderBrowser.ts";

type Operation<A> = Effect.Effect<A, VideoEditorError>;

export interface NewProposal {
  readonly summary: string;
  readonly reason?: string;
  readonly changes: ReadonlyArray<Change>;
}
export interface NewQuestion {
  readonly header: string;
  readonly text: string;
  readonly footage?: Question["footage"];
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly detail: string;
    readonly changes: ReadonlyArray<Change>;
  }>;
}
export interface CutOptions {
  readonly version?: number;
  readonly withProposals?: ReadonlyArray<string>;
}

/**
 * `directory` is always the absolute path of a project folder. Operations that take an `Author`
 * refuse an agent on Main and on any cut that is not its own thread's.
 */
export class VideoEditor extends Context.Service<
  VideoEditor,
  {
    readonly find: (
      cwd: string,
    ) => Operation<ReadonlyArray<{ readonly directory: string; readonly name: string }>>;
    readonly create: (directory: string, name: string, fps: FrameRate) => Operation<ProjectView>;
    readonly read: (directory: string) => Operation<ProjectView>;
    /** The project now, then again after every change. */
    readonly watch: (directory: string) => Stream.Stream<ProjectView, VideoEditorError>;

    /** Facts about a file, imported or not. */
    readonly inspect: (file: string) => Operation<MediaTools.MediaFacts>;
    readonly importMedia: (directory: string, source: string) => Operation<Media>;
    readonly readFootage: (directory: string, mediaId: string) => Operation<Footage>;
    /** Replaces the words, the moments or both. */
    readonly describeFootage: (
      directory: string,
      footage: Pick<Footage, "mediaId"> & Partial<Footage>,
    ) => Operation<Footage>;
    /** A cached still, as an absolute path. */
    readonly frame: (directory: string, mediaId: string, at: number) => Operation<string>;
    readonly peaks: (directory: string, mediaId: string) => Operation<ReadonlyArray<number>>;

    /** The thread's cut, started from `from` the first time. */
    readonly openCut: (
      directory: string,
      threadId: string,
      name: string,
      from: string,
    ) => Operation<CutView>;
    readonly renameCut: (directory: string, cutId: string, name: string) => Operation<CutView>;
    readonly readCut: (
      directory: string,
      cutId: string,
      options?: CutOptions,
    ) => Operation<CutView>;
    /** Changes the cut at once. All changes or none. */
    readonly edit: (
      directory: string,
      cutId: string,
      by: Author,
      summary: string,
      changes: ReadonlyArray<Change>,
      reason?: string,
    ) => Operation<CutView>;
    readonly undo: (directory: string, cutId: string, by: Author) => Operation<CutView>;
    readonly redo: (directory: string, cutId: string, by: Author) => Operation<CutView>;
    readonly lock: (
      directory: string,
      cutId: string,
      shotId: string,
      by: Author,
      reason?: string,
    ) => Operation<CutView>;
    /** Only for the user: callers must not offer it to agents. */
    readonly unlock: (directory: string, cutId: string, shotId: string) => Operation<CutView>;
    /** Only for the user, like everything else that changes Main. */
    readonly bringIntoMain: (directory: string, cutId: string) => Operation<CutView>;
    readonly versions: (directory: string, cutId: string) => Operation<ReadonlyArray<VersionView>>;
    readonly restoreVersion: (
      directory: string,
      cutId: string,
      version: number,
      by: Author,
    ) => Operation<CutView>;
    readonly nameVersion: (
      directory: string,
      cutId: string,
      version: number,
      label: string,
    ) => Operation<CutView>;

    /** Saves each proposal for review. The cut does not change. */
    readonly propose: (
      directory: string,
      cutId: string,
      by: Author,
      proposals: ReadonlyArray<NewProposal>,
    ) => Operation<ReadonlyArray<Proposal>>;
    /** Every proposal made for the cut, decided ones included. Oldest first. */
    readonly proposals: (directory: string, cutId: string) => Operation<ReadonlyArray<Proposal>>;
    readonly decideProposal: (
      directory: string,
      proposalId: string,
      by: Author,
      accept: boolean,
      feedback?: string,
    ) => Operation<CutView>;
    readonly ask: (
      directory: string,
      cutId: string,
      by: Author,
      question: NewQuestion,
    ) => Operation<CutView>;
    readonly answerQuestion: (
      directory: string,
      questionId: string,
      answer: { readonly optionId?: string; readonly text?: string },
    ) => Operation<CutView>;
    readonly compare: (directory: string, cutId: string, against: Against) => Operation<Comparison>;
    readonly decideChanges: (
      directory: string,
      cutId: string,
      against: Against,
      changeIds: ReadonlyArray<string>,
      accept: boolean,
    ) => Operation<Comparison>;

    readonly composition: (
      directory: string,
      cutId: string,
      withProposals?: ReadonlyArray<string>,
    ) => Operation<string>;
    /** Returns at once. The same request for the same version joins the job it already has. */
    readonly startRender: (directory: string, request: RenderRequest) => Operation<RenderJob>;
    readonly cancelRender: (directory: string, jobId: string) => Operation<RenderJob>;
    /** The job once it is done, failed or cancelled. */
    readonly awaitRender: (directory: string, jobId: string) => Operation<RenderJob>;
    /** Starts the download that renders wait for. Only on the user's own word, never an agent's. */
    readonly installRenderer: Effect.Effect<void>;
    readonly cancelRendererInstall: Effect.Effect<void>;
  }
>()("@editor/video/VideoEditor") {}

const decodeProject = Schema.decodeUnknownEffect(Schema.fromJsonString(Project));
const decodeVersion = Schema.decodeUnknownEffect(Schema.fromJsonString(Version));
const decodeProposal = Schema.decodeUnknownEffect(Schema.fromJsonString(Proposal));
const decodeQuestion = Schema.decodeUnknownEffect(Schema.fromJsonString(Question));
const decodeFootage = Schema.decodeUnknownEffect(Schema.fromJsonString(Footage));
const checkFootage = Schema.decodeUnknownEffect(Footage);
const decodeJob = Schema.decodeUnknownEffect(Schema.fromJsonString(RenderJob));
const decodePeaks = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.Number)));
const checkFrameRate = Schema.decodeUnknownEffect(FrameRate);

const failure = (code: VideoEditorError["code"], message: string) =>
  new VideoEditorError({ code, message });

const toStorageError = (cause: { readonly message: string }) =>
  new VideoEditorError({ code: "storage_failed", message: cause.message, cause });

const isEditError = Schema.is(Edit.EditError);

/** Runs a pure edit rule, turning what it throws into a typed failure. */
const rule = <A>(evaluate: () => A): Operation<A> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(evaluate());
    } catch (error) {
      if (isEditError(error)) return Effect.fail(failure(error.code, error.message));
      throw error;
    }
  });

/** The result of a rule, or null when it refuses. */
const attempt = <A>(evaluate: () => A): A | null => {
  try {
    return evaluate();
  } catch (error) {
    if (isEditError(error)) return null;
    throw error;
  }
};

const fileSafe = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(-60) || "media";

const USER: Author = { kind: "user" };
const isFinished = ({ status }: RenderJob) => status !== "waiting" && status !== "running";
const CANCELLED = { status: "cancelled", stage: "Cancelled" } as const;
/** Agents read this when their export takes long, and pass it on. */
const NEEDS_RENDERER =
  "Waiting for the user to allow a one-time download in the app. The export starts by itself afterwards.";
/** Notes say why; two cuts that only differ there are the same film. */
const film = ({ notes: _notes, ...content }: CutContent) => content;

interface RunningJob {
  job: RenderJob;
  readonly finished: Deferred.Deferred<RenderJob>;
  readonly cancel: Effect.Effect<void>;
}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const browser = yield* RenderBrowser.RenderBrowser;
  const scope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<string>();
  const oneRender = yield* Semaphore.make(1);
  /** By real project folder, then job id: this run's jobs. */
  const jobs = new Map<string, Map<string, RunningJob>>();
  const changed = yield* PubSub.sliding<string>(256);
  const revisions = new Map<string, number>();
  const services = Context.make(FileSystem.FileSystem, fs).pipe(
    Context.add(Path.Path, path),
    Context.add(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const newIds = Effect.fnUntraced(function* (count: number) {
    const ids = yield* Effect.all(Array.from({ length: count }, () => random.uuidV4()));
    return (prefix: string) => `${prefix}_${ids.pop()!.replaceAll("-", "").slice(0, 12)}`;
  });

  // ── Files ───────────────────────────────────────────────────

  const projectFile = (directory: string) => path.join(directory, "project.json");
  const recordFile = (directory: string, folder: string, id: string | number) =>
    path.join(directory, folder, `${id}.json`);

  /** One name for a project folder, however its path is spelled. */
  const keyOf = (directory: string) =>
    fs.realPath(directory).pipe(Effect.orElseSucceed(() => path.resolve(directory)));

  const announce = Effect.fnUntraced(function* (directory: string) {
    const key = yield* keyOf(directory);
    revisions.set(key, (revisions.get(key) ?? 0) + 1);
    yield* PubSub.publish(changed, key);
  });

  /** One change at a time per project. Watchers hear about it once it is complete. */
  const exclusive = <A>(directory: string, operation: Operation<A>): Operation<A> =>
    keyOf(directory).pipe(Effect.flatMap((key) => locks.withLock(key, operation)));
  const changing = <A>(directory: string, operation: Operation<A>): Operation<A> =>
    exclusive(directory, operation).pipe(Effect.tap(() => announce(directory)));

  /** Refuses a folder that a link points elsewhere: a caller may only be allowed to write here. */
  const ownFolder = Effect.fnUntraced(function* (directory: string, name: string) {
    const folder = path.join(directory, name);
    yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.mapError(toStorageError));
    const [root, actual] = yield* Effect.all([fs.realPath(directory), fs.realPath(folder)]).pipe(
      Effect.mapError(toStorageError),
    );
    if (actual !== path.join(root, name))
      return yield* failure("invalid_project", `${folder} is a link to another folder.`);
    return folder;
  });

  const writeJson = (filePath: string, value: unknown) =>
    writeFileStringAtomically({
      filePath,
      contents: `${JSON.stringify(value, null, 2)}\n`,
    }).pipe(Effect.provide(services), Effect.mapError(toStorageError));

  const writeRecord = Effect.fnUntraced(function* (
    directory: string,
    folder: string,
    id: string | number,
    value: unknown,
  ) {
    yield* ownFolder(directory, folder);
    yield* writeJson(recordFile(directory, folder, id), value);
  });

  const damaged = (file: string) => (cause: { readonly message: string }) =>
    failure(
      "invalid_project",
      `${file} is damaged or from another version of the app: ${cause.message}`,
    );

  const readProject = Effect.fnUntraced(function* (directory: string) {
    const file = projectFile(directory);
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() =>
          failure("not_found", `${directory} is not a video project: it has no project.json.`),
        ),
      );
    return yield* decodeProject(text).pipe(Effect.mapError(damaged(file)));
  });
  const writeProject = (directory: string, project: Project) =>
    writeJson(projectFile(directory), project);

  const readVersion = Effect.fnUntraced(function* (directory: string, id: number) {
    const file = recordFile(directory, "versions", id);
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError(() => failure("not_found", `This project has no version ${id}.`)));
    return yield* decodeVersion(text).pipe(Effect.mapError(damaged(file)));
  });

  /** Ids come from callers and name files, so their shape is checked first. */
  const readRecord = <A>(
    decode: (text: string) => Effect.Effect<A, { readonly message: string }>,
    folder: string,
    prefix: string,
  ) =>
    Effect.fnUntraced(function* (directory: string, id: string) {
      const missing = failure("not_found", `No ${prefix} ${id} in this project.`);
      if (!new RegExp(`^${prefix}_[a-z0-9]+$`).test(id)) return yield* missing;
      const file = recordFile(directory, folder, id);
      const text = yield* fs.readFileString(file).pipe(Effect.mapError(() => missing));
      return yield* decode(text).pipe(Effect.mapError(damaged(file)));
    });
  const readProposal = readRecord(decodeProposal, "proposals", "proposal");
  const readQuestion = readRecord(decodeQuestion, "questions", "question");
  const readJob = readRecord(decodeJob, "jobs", "job");

  const readAll = Effect.fnUntraced(function* <A>(
    directory: string,
    folder: string,
    read: (directory: string, id: string) => Operation<A>,
  ) {
    const names = yield* fs
      .readDirectory(path.join(directory, folder))
      .pipe(Effect.orElseSucceed(() => []));
    return yield* Effect.forEach(
      names.filter((name) => name.endsWith(".json")),
      (name) => read(directory, name.slice(0, -".json".length)),
      { concurrency: 8 },
    );
  });

  const readFootageOf = Effect.fnUntraced(function* (directory: string, mediaId: string) {
    const file = recordFile(directory, "footage", mediaId);
    if (!(yield* fs.exists(file).pipe(Effect.mapError(toStorageError))))
      return { mediaId, words: [], moments: [] } satisfies Footage;
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(toStorageError));
    return yield* decodeFootage(text).pipe(Effect.mapError(damaged(file)));
  });
  const readAllFootage = (directory: string, project: Project) =>
    Effect.forEach(project.media, ({ id }) => readFootageOf(directory, id), { concurrency: 8 });

  // ── Cuts ────────────────────────────────────────────────────

  const findCut = (project: Project, cutId: string) => {
    const cut = project.cuts.find(({ id }) => id === cutId);
    return cut === undefined
      ? Effect.fail(failure("not_found", `No cut ${cutId} in this project.`))
      : Effect.succeed(cut);
  };
  const withCut = (project: Project, cut: Cut): Project => ({
    ...project,
    cuts: project.cuts.map((other) => (other.id === cut.id ? cut : other)),
  });
  const findMedia = (project: Project, mediaId: string) => {
    const media = project.media.find(({ id }) => id === mediaId);
    return media === undefined
      ? Effect.fail(failure("not_found", `No media ${mediaId} in this project.`))
      : Effect.succeed(media);
  };

  /** Main belongs to the user, and every other cut to its own thread. */
  const assertMayChange = (cut: Cut, by: Author) =>
    by.kind === "user" || (cut.id !== MAIN_CUT && cut.threadId === (by.threadId ?? ""))
      ? Effect.void
      : Effect.fail(
          failure(
            "not_your_cut",
            cut.id === MAIN_CUT
              ? "Only the user changes Main. Edit your own cut; the user brings it into Main."
              : `The cut “${cut.name}” belongs to another thread.`,
          ),
        );

  const lockedShots = (cut: Cut) => new Set(cut.locks.map(({ shotId }) => shotId));
  const editContext = (project: Project, cut: Cut): Edit.EditContext => ({
    media: project.media,
    lockedShotIds: lockedShots(cut),
  });

  const openForChange = Effect.fnUntraced(function* (directory: string, cutId: string, by: Author) {
    const project = yield* readProject(directory);
    const cut = yield* findCut(project, cutId);
    yield* assertMayChange(cut, by);
    const { content } = yield* readVersion(directory, cut.head);
    return { project, cut, content };
  });

  /** The version is on disk before project.json points at it, so a crash never leaves a gap. */
  const commit = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    cut: Cut,
    version: Omit<Version, "id" | "parent" | "at"> & { readonly at?: string },
  ) {
    const id = project.lastVersion + 1;
    const at = version.at ?? (yield* now);
    yield* writeRecord(directory, "versions", id, {
      id,
      parent: cut.head,
      ...version,
      at,
    } satisfies Version);
    const next = withCut({ ...project, lastVersion: id }, { ...cut, head: id, redo: [] });
    yield* writeProject(directory, next);
    return next;
  });

  const acceptedContent = (
    project: Project,
    cut: Cut,
    content: CutContent,
    proposal: Pick<Proposal, "id" | "summary" | "reason" | "changes" | "before">,
  ) =>
    rule(() => {
      const notes = Edit.explain(content, proposal.changes, proposal.summary, proposal.reason);
      // Locks first: the refusal the caller can act on.
      const next = Edit.applyChanges(editContext(project, cut), content, [
        ...notes,
        ...proposal.changes,
      ]);
      return { next, now: Edit.overwritten(content, proposal.changes) };
    }).pipe(
      Effect.filterOrFail(
        ({ now: current }) => Edit.sameValue(current, proposal.before),
        () =>
          failure(
            "stale",
            `Proposal ${proposal.id} changes something that was edited after it was made. Read the cut and propose again.`,
          ),
      ),
      Effect.map(({ next }) => next),
    );

  const allProposals = (directory: string) =>
    readAll(directory, "proposals", readProposal).pipe(
      Effect.map((all) =>
        all.toSorted((left, right) => left.at.localeCompare(right.at) || left.order - right.order),
      ),
    );
  const pendingProposals = (directory: string) =>
    allProposals(directory).pipe(
      Effect.map((all) => all.filter(({ status }) => status === "pending")),
    );
  const openQuestions = (directory: string) =>
    readAll(directory, "questions", readQuestion).pipe(
      Effect.map((all) => all.filter(({ answer }) => answer === undefined)),
    );

  interface Waiting {
    readonly proposals: ReadonlyArray<Proposal>;
    readonly questions: ReadonlyArray<Question>;
    readonly main: Version;
  }
  const waiting = Effect.fnUntraced(function* (directory: string, project: Project) {
    const [proposals, questions, main] = yield* Effect.all(
      [
        pendingProposals(directory),
        openQuestions(directory),
        readVersion(directory, project.cuts[0]!.head),
      ],
      { concurrency: 3 },
    );
    return { proposals, questions, main } satisfies Waiting;
  });

  const summarize = (
    project: Project,
    cut: Cut,
    content: CutContent,
    { proposals, questions, main }: Waiting,
  ): CutSummary => {
    const isMain = cut.id === MAIN_CUT;
    const inMain = isMain || Edit.sameValue(film(content), film(main.content));
    return {
      id: cut.id,
      name: cut.name,
      threadId: cut.threadId,
      startedFrom: cut.startedFrom,
      aspect: content.aspect,
      length: Edit.layout(project.fps, content).length,
      shotCount: content.shots.length,
      version: cut.head,
      canUndo: cut.head !== cut.base,
      canRedo: cut.redo.length > 0,
      locks: cut.locks,
      pendingProposals: proposals.filter(({ cutId }) => cutId === cut.id).length,
      hasQuestion: questions.some(({ cutId }) => cutId === cut.id),
      inMain,
      mainChanged:
        !inMain &&
        cut.startedFrom === MAIN_CUT &&
        main.id !== cut.base &&
        main.broughtIn?.cutId !== cut.id,
    };
  };

  /** The jobs of earlier runs, with this run's on top. */
  const readJobs = Effect.fnUntraced(function* (directory: string) {
    const running = jobs.get(yield* keyOf(directory)) ?? new Map<string, RunningJob>();
    const saved = yield* readAll(directory, "jobs", readJob);
    const all = new Map(
      saved.map((job): [string, RenderJob] => [
        job.id,
        isFinished(job) ? job : { ...job, status: "cancelled", error: "The app was closed." },
      ]),
    );
    for (const { job } of running.values()) all.set(job.id, job);
    return [...all.values()].toSorted((left, right) =>
      right.startedAt.localeCompare(left.startedAt),
    );
  });

  const viewProject = Effect.fnUntraced(function* (directory: string) {
    const project = yield* readProject(directory);
    const open = yield* waiting(directory, project);
    const cuts = yield* Effect.forEach(project.cuts, (cut) =>
      Effect.map(readVersion(directory, cut.head), ({ content }) =>
        summarize(project, cut, content, open),
      ),
    );
    return {
      directory,
      id: project.id,
      name: project.name,
      fps: project.fps,
      media: project.media,
      cuts,
      jobs: yield* readJobs(directory),
      renderer: yield* browser.state,
      revision: revisions.get(yield* keyOf(directory)) ?? 0,
    } satisfies ProjectView;
  });

  /** The content of a cut at a version, or with proposals accepted. */
  const contentOf = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    cut: Cut,
    { version, withProposals = [] }: CutOptions,
  ) {
    let { content } = yield* readVersion(directory, version ?? cut.head);
    for (const id of withProposals) {
      const proposal = yield* readProposal(directory, id);
      yield* assertPending(proposal);
      content = yield* acceptedContent(project, cut, content, proposal);
    }
    return content;
  });

  const viewCut = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    cutId: string,
    options: CutOptions = {},
  ) {
    const cut = yield* findCut(project, cutId);
    const content = yield* contentOf(directory, project, cut, options);
    const open = yield* waiting(directory, project);
    const { content: current } = yield* readVersion(directory, cut.head);
    const lengthWith = (changes: ReadonlyArray<Change>) =>
      attempt(
        () =>
          Edit.layout(project.fps, Edit.applyChanges(editContext(project, cut), current, changes))
            .length,
      );
    const question = open.questions.find((candidate) => candidate.cutId === cut.id);
    return {
      ...summarize(project, cut, content, open),
      content,
      timeline: Edit.layout(project.fps, content, yield* readAllFootage(directory, project)),
      proposals: open.proposals
        .filter((proposal) => proposal.cutId === cut.id)
        .map((proposal) => ({
          ...proposal,
          length: Edit.sameValue(Edit.overwritten(current, proposal.changes), proposal.before)
            ? lengthWith(proposal.changes)
            : null,
        })),
      question:
        question === undefined
          ? null
          : {
              ...question,
              options: question.options.map((option) => ({
                ...option,
                length: lengthWith(option.changes),
              })),
            },
    } satisfies CutView;
  });

  const assertPending = (proposal: Proposal) =>
    proposal.status === "pending"
      ? Effect.void
      : Effect.fail(
          failure("already_decided", `Proposal ${proposal.id} was already ${proposal.status}.`),
        );

  // ── Operations ──────────────────────────────────────────────

  const find = Effect.fn("VideoEditor.find")(function* (cwd: string) {
    const names = yield* fs.readDirectory(cwd).pipe(Effect.orElseSucceed(() => []));
    const folders = [
      cwd,
      ...names.filter((name) => !name.startsWith(".")).map((name) => path.join(cwd, name)),
    ];
    const found = yield* Effect.forEach(
      folders,
      (directory) =>
        fs.exists(projectFile(directory)).pipe(
          Effect.orElseSucceed(() => false),
          // Another tool's project.json is not ours to complain about.
          Effect.flatMap((exists) =>
            exists ? Effect.option(readProject(directory)) : Effect.succeedNone,
          ),
          Effect.map((project) =>
            project._tag === "Some" ? [{ directory, name: project.value.name }] : [],
          ),
        ),
      { concurrency: 8 },
    );
    return found.flat();
  });

  const create = Effect.fn("VideoEditor.create")(function* (
    directory: string,
    name: string,
    fps: FrameRate,
  ) {
    yield* checkFrameRate(fps).pipe(
      Effect.mapError((cause) => failure("invalid_project", cause.message)),
    );
    const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    if (entries.length > 0)
      return yield* failure("invalid_project", `${directory} is not empty. Choose a new folder.`);
    const at = yield* now;
    const project: Project = {
      formatVersion: FORMAT_VERSION,
      id: (yield* newIds(1))("project"),
      name,
      createdAt: at,
      fps,
      media: [],
      cuts: [
        {
          id: MAIN_CUT,
          name: "Main",
          threadId: null,
          createdAt: at,
          startedFrom: null,
          base: 0,
          head: 0,
          redo: [],
          locks: [],
          named: [],
          decisions: [],
        },
      ],
      lastVersion: 0,
    };
    yield* writeRecord(directory, "versions", 0, {
      id: 0,
      parent: null,
      at,
      by: USER,
      summary: "New project",
      content: EMPTY_CONTENT,
    } satisfies Version);
    yield* writeProject(directory, project);
    return yield* viewProject(directory);
  });

  const watch = (directory: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const key = yield* keyOf(directory);
        // Subscribed before the first read, so no change falls between them.
        const events = yield* PubSub.subscribe(changed);
        return Stream.make(key).pipe(
          Stream.concat(Stream.fromSubscription(events)),
          Stream.filter((one) => one === key),
          Stream.mapEffect(() => exclusive(directory, viewProject(directory))),
        );
      }),
    );

  const importMedia = Effect.fn("VideoEditor.importMedia")(function* (
    directory: string,
    source: string,
  ) {
    yield* readProject(directory);
    const facts = yield* MediaTools.probe(source).pipe(Effect.provide(services));
    const id = (yield* newIds(1))("media");
    const name = path.basename(source);
    const file = `media/${id}-${fileSafe(name)}`;
    const target = path.join(directory, file);
    yield* ownFolder(directory, "media");
    yield* fs.copyFile(source, target).pipe(
      Effect.onError(() => Effect.ignore(fs.remove(target))),
      Effect.mapError(toStorageError),
    );
    const { size } = yield* fs.stat(target).pipe(Effect.mapError(toStorageError));
    const media: Media = { id, name, file, bytes: Number(size), ...facts };
    // Probing and copying a long file must not hold up edits.
    yield* changing(
      directory,
      Effect.gen(function* () {
        const project = yield* readProject(directory);
        yield* writeProject(directory, { ...project, media: [...project.media, media] });
      }),
    );
    return media;
  });

  const readFootage = Effect.fn("VideoEditor.readFootage")(function* (
    directory: string,
    mediaId: string,
  ) {
    yield* findMedia(yield* readProject(directory), mediaId);
    return yield* readFootageOf(directory, mediaId);
  });

  const describeFootage = Effect.fn("VideoEditor.describeFootage")(function* (
    directory: string,
    given: Pick<Footage, "mediaId"> & Partial<Footage>,
  ) {
    const media = yield* findMedia(yield* readProject(directory), given.mediaId);
    const next = yield* checkFootage({
      ...(yield* readFootageOf(directory, media.id)),
      ...given,
    }).pipe(Effect.mapError((cause) => failure("invalid_change", cause.message)));
    const footage: Footage = {
      ...next,
      words: next.words.toSorted((left, right) => left.start - right.start),
      moments: next.moments.toSorted((left, right) => left.in - right.in),
    };
    const end = media.duration + 0.5;
    const outside =
      footage.words.some((word) => word.end < word.start || word.end > end) ||
      footage.moments.some((moment) => moment.out <= moment.in || moment.out > end);
    if (outside)
      return yield* failure(
        "invalid_change",
        `Every word and moment must end after it starts and lie within the ${media.duration} s of ${media.name}.`,
      );
    yield* writeRecord(directory, "footage", media.id, footage);
    return footage;
  });

  const cached = Effect.fnUntraced(function* (
    directory: string,
    mediaId: string,
    name: string,
    produce: (source: string, partial: string) => Operation<void>,
  ) {
    const media = yield* findMedia(yield* readProject(directory), mediaId);
    const file = path.join(yield* ownFolder(directory, "cache"), `${mediaId}-${name}`);
    if (yield* fs.exists(file).pipe(Effect.mapError(toStorageError))) return file;
    const partial = path.join(directory, "cache", `.${(yield* newIds(1))("part")}`);
    yield* produce(path.join(directory, media.file), partial).pipe(
      Effect.andThen(fs.rename(partial, file).pipe(Effect.mapError(toStorageError))),
      Effect.ensuring(Effect.ignore(fs.remove(partial))),
    );
    return file;
  });

  const frame = Effect.fn("VideoEditor.frame")(function* (
    directory: string,
    mediaId: string,
    at: number,
  ) {
    const media = yield* findMedia(yield* readProject(directory), mediaId);
    // The last moment of a file has no frame after it.
    const time = Math.max(0, Math.min(at, media.duration - 0.1));
    return yield* cached(directory, mediaId, `${Math.round(time * 100)}.jpg`, (source, partial) =>
      MediaTools.frame(source, time, partial).pipe(Effect.provide(services)),
    );
  });

  const peaks = Effect.fn("VideoEditor.peaks")(function* (directory: string, mediaId: string) {
    const file = yield* cached(directory, mediaId, "peaks.json", (source, partial) =>
      MediaTools.peaks(source).pipe(
        Effect.provide(services),
        Effect.flatMap((values) =>
          fs.writeFileString(partial, JSON.stringify(values)).pipe(Effect.mapError(toStorageError)),
        ),
      ),
    );
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(toStorageError));
    return yield* decodePeaks(text).pipe(Effect.mapError(damaged(file)));
  });

  const openCut = Effect.fn("VideoEditor.openCut")(function* (
    directory: string,
    threadId: string,
    name: string,
    from: string,
  ) {
    const project = yield* readProject(directory);
    const existing = project.cuts.find((cut) => cut.threadId === threadId);
    if (existing !== undefined) return yield* viewCut(directory, project, existing.id);
    const source = yield* findCut(project, from);
    const cut: Cut = {
      id: (yield* newIds(1))("cut"),
      name,
      threadId,
      createdAt: yield* now,
      startedFrom: source.id,
      base: source.head,
      head: source.head,
      redo: [],
      locks: source.locks,
      named: [],
      decisions: [],
    };
    const next: Project = { ...project, cuts: [...project.cuts, cut] };
    yield* writeProject(directory, next);
    return yield* viewCut(directory, next, cut.id);
  });

  const updateCut = Effect.fnUntraced(function* (
    directory: string,
    cutId: string,
    update: (cut: Cut) => Cut,
  ) {
    const project = yield* readProject(directory);
    const next = withCut(project, update(yield* findCut(project, cutId)));
    yield* writeProject(directory, next);
    return yield* viewCut(directory, next, cutId);
  });

  const edit = Effect.fn("VideoEditor.edit")(function* (
    directory: string,
    cutId: string,
    by: Author,
    summary: string,
    requested: ReadonlyArray<Change>,
    reason = "",
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, by);
    const newId = yield* newIds(requested.length);
    const next = yield* rule(() => {
      const changes = Edit.assignIds(requested, newId);
      return Edit.applyChanges(editContext(project, cut), content, [
        ...Edit.explain(content, changes, summary, reason),
        ...changes,
      ]);
    });
    const saved = yield* commit(directory, project, cut, { by, summary, content: next });
    return yield* viewCut(directory, saved, cutId);
  });

  /** Undo and redo move `head`; no version is lost. */
  const travel = Effect.fn("VideoEditor.travel")(function* (
    directory: string,
    cutId: string,
    by: Author,
    direction: "undo" | "redo",
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, by);
    const current = yield* readVersion(directory, cut.head);
    const target =
      direction === "redo" ? cut.redo.at(-1) : cut.head === cut.base ? undefined : current.parent;
    if (target === undefined || target === null)
      return yield* failure("nothing_to_undo", `There is nothing to ${direction}.`);
    const next = yield* readVersion(directory, target);
    // Locks that came in with another cut leave with it, and return with it.
    let kept = cut.locks;
    if (direction === "undo" && current.broughtIn !== undefined)
      kept = kept.filter(({ at }) => at !== current.at);
    const blocked = Edit.lockedShotDifference(
      new Set(kept.map(({ shotId }) => shotId)),
      content,
      next.content,
    );
    if (blocked !== undefined)
      return yield* failure(
        "shot_locked",
        `This ${direction} would change shot ${blocked}, which is locked. Only the user can unlock it.`,
      );
    if (direction === "redo" && next.broughtIn !== undefined) {
      const source = project.cuts.find(({ id }) => id === next.broughtIn!.cutId);
      kept = mergeLocks(kept, source?.locks ?? [], next.content, next.at);
    }
    const saved = withCut(project, {
      ...cut,
      head: target,
      locks: kept,
      redo: direction === "undo" ? [...cut.redo, cut.head] : cut.redo.slice(0, -1),
    });
    yield* writeProject(directory, saved);
    return yield* viewCut(directory, saved, cutId);
  });

  /** The locks brought in are marked with the time of the version that brought them. */
  const mergeLocks = (
    own: Cut["locks"],
    incoming: Cut["locks"],
    content: CutContent,
    at: string,
  ): Cut["locks"] => [
    ...own,
    ...incoming
      .filter(
        ({ shotId }) =>
          !own.some((lock) => lock.shotId === shotId) &&
          content.shots.some(({ id }) => id === shotId),
      )
      .map((lock) => ({ ...lock, at })),
  ];

  const lock = Effect.fn("VideoEditor.lock")(function* (
    directory: string,
    cutId: string,
    shotId: string,
    by: Author,
    reason?: string,
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, by);
    if (!content.shots.some(({ id }) => id === shotId))
      return yield* failure("not_found", `No shot ${shotId} in this cut.`);
    if (lockedShots(cut).has(shotId)) return yield* viewCut(directory, project, cutId);
    const entry = { shotId, by, at: yield* now, ...(reason === undefined ? {} : { reason }) };
    return yield* updateCut(directory, cutId, (current) => ({
      ...current,
      locks: [...current.locks, entry],
    }));
  });

  const replaceContent = Effect.fnUntraced(function* (
    directory: string,
    { project, cut, content }: Effect.Success<ReturnType<typeof openForChange>>,
    next: CutContent,
    version: Omit<Version, "id" | "parent" | "at" | "content"> & { readonly at?: string },
  ) {
    const blocked = Edit.lockedShotDifference(lockedShots(cut), content, next);
    if (blocked !== undefined)
      return yield* failure(
        "shot_locked",
        `This would change shot ${blocked}, which is locked in ${cut.name}. Unlock it first.`,
      );
    return yield* commit(directory, project, cut, { ...version, content: next });
  });

  const bringIntoMain = Effect.fn("VideoEditor.bringIntoMain")(function* (
    directory: string,
    cutId: string,
  ) {
    const main = yield* openForChange(directory, MAIN_CUT, USER);
    const source = yield* findCut(main.project, cutId);
    if (source.id === MAIN_CUT) return yield* failure("invalid_change", "This is the main cut.");
    const { content } = yield* readVersion(directory, source.head);
    const at = yield* now;
    const saved = yield* replaceContent(directory, main, content, {
      at,
      by: USER,
      summary: `Brought in “${source.name}”`,
      broughtIn: { cutId, version: source.head },
    });
    const next = withCut(saved, {
      ...saved.cuts[0]!,
      locks: mergeLocks(main.cut.locks, source.locks, content, at),
    });
    yield* writeProject(directory, next);
    return yield* viewCut(directory, next, MAIN_CUT);
  });

  const versions = Effect.fn("VideoEditor.versions")(function* (directory: string, cutId: string) {
    const project = yield* readProject(directory);
    const cut = yield* findCut(project, cutId);
    const views: Array<VersionView> = [];
    for (let id: number | null = cut.head; id !== null;) {
      const { at, by, summary, broughtIn, parent, content }: Version = yield* readVersion(
        directory,
        id,
      );
      const version = id;
      views.push({
        id,
        at,
        by,
        summary,
        ...(broughtIn === undefined ? {} : { broughtIn }),
        label: cut.named.find((named) => named.version === version)?.label ?? null,
        length: Edit.layout(project.fps, content).length,
      });
      id = id === cut.base ? null : parent;
    }
    return views;
  });

  const restoreVersion = Effect.fn("VideoEditor.restoreVersion")(function* (
    directory: string,
    cutId: string,
    version: number,
    by: Author,
  ) {
    const open = yield* openForChange(directory, cutId, by);
    const { content, summary } = yield* readVersion(directory, version);
    const label = open.cut.named.find((named) => named.version === version)?.label ?? summary;
    const saved = yield* replaceContent(directory, open, content, {
      by,
      summary: `Went back to “${label}”`,
    });
    return yield* viewCut(directory, saved, cutId);
  });

  const propose = Effect.fn("VideoEditor.propose")(function* (
    directory: string,
    cutId: string,
    by: Author,
    proposals: ReadonlyArray<NewProposal>,
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, by);
    const at = yield* now;
    const newId = yield* newIds(
      proposals.reduce((count, { changes }) => count + changes.length + 1, 0),
    );
    // Check all of them before saving any.
    const made = yield* Effect.forEach(
      proposals,
      ({ summary, reason = "", changes: requested }, order) =>
        rule((): Proposal => {
          if (requested.length === 0)
            throw new Edit.EditError({
              code: "invalid_change",
              message: `"${summary}" has no changes.`,
            });
          const changes = Edit.assignIds(requested, newId);
          Edit.applyChanges(editContext(project, cut), content, changes);
          const before = Edit.overwritten(content, changes);
          return {
            id: newId("proposal"),
            cutId,
            order,
            summary,
            reason,
            by,
            at,
            changes,
            before,
            status: "pending",
          };
        }),
    );
    yield* Effect.forEach(made, (proposal) =>
      writeRecord(directory, "proposals", proposal.id, proposal),
    );
    return made;
  });

  const decideProposal = Effect.fn("VideoEditor.decideProposal")(function* (
    directory: string,
    proposalId: string,
    by: Author,
    accept: boolean,
    feedback?: string,
  ) {
    const proposal = yield* readProposal(directory, proposalId);
    const { project, cut, content } = yield* openForChange(directory, proposal.cutId, by);
    yield* assertPending(proposal);
    let saved = project;
    if (accept) {
      const next = yield* acceptedContent(project, cut, content, proposal);
      saved = yield* commit(directory, project, cut, {
        by,
        summary: proposal.summary,
        proposalId,
        content: next,
      });
    }
    yield* writeRecord(directory, "proposals", proposalId, {
      ...proposal,
      status: accept ? "accepted" : "rejected",
      decidedAt: yield* now,
      ...(accept ? { version: saved.lastVersion } : {}),
      ...(feedback === undefined ? {} : { feedback }),
    } satisfies Proposal);
    return yield* viewCut(directory, saved, cut.id);
  });

  const ask = Effect.fn("VideoEditor.ask")(function* (
    directory: string,
    cutId: string,
    by: Author,
    { header, text, footage, options }: NewQuestion,
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, by);
    if ((yield* openQuestions(directory)).some((question) => question.cutId === cutId))
      return yield* failure(
        "invalid_change",
        "This cut already has a question waiting for the user.",
      );
    if (options.length < 2)
      return yield* failure("invalid_change", "A question needs at least two options.");
    const newId = yield* newIds(
      options.reduce((count, { changes }) => count + changes.length + 1, 1),
    );
    const question = yield* rule((): Question => ({
      id: newId("question"),
      cutId,
      header,
      text,
      by,
      at: "",
      ...(footage === undefined ? {} : { footage }),
      options: options.map(({ label, detail, changes: requested }) => {
        const changes = Edit.assignIds(requested, newId);
        Edit.applyChanges(editContext(project, cut), content, changes);
        return { id: newId("option"), label, detail, changes };
      }),
    }));
    yield* writeRecord(directory, "questions", question.id, { ...question, at: yield* now });
    return yield* viewCut(directory, project, cutId);
  });

  const answerQuestion = Effect.fn("VideoEditor.answerQuestion")(function* (
    directory: string,
    questionId: string,
    { optionId, text }: { readonly optionId?: string; readonly text?: string },
  ) {
    const question = yield* readQuestion(directory, questionId);
    if (question.answer !== undefined)
      return yield* failure("already_decided", `“${question.header}” was already answered.`);
    if ((optionId === undefined) === (text === undefined))
      return yield* failure("invalid_change", "Answer with an option or with text, not both.");
    const { project, cut, content } = yield* openForChange(directory, question.cutId, USER);
    const option = question.options.find(({ id }) => id === optionId);
    if (optionId !== undefined && option === undefined)
      return yield* failure("not_found", `This question has no option ${optionId}.`);
    let saved = project;
    if (option !== undefined && option.changes.length > 0) {
      const next = yield* rule(() =>
        Edit.applyChanges(editContext(project, cut), content, [
          ...Edit.explain(
            content,
            option.changes,
            `${question.header}: ${option.label}`,
            "You chose this.",
          ),
          ...option.changes,
        ]),
      );
      saved = yield* commit(directory, project, cut, {
        by: USER,
        summary: `${question.header}: ${option.label}`,
        content: next,
      });
    }
    yield* writeRecord(directory, "questions", questionId, {
      ...question,
      answer: {
        at: yield* now,
        optionId: option?.id ?? null,
        ...(text === undefined ? {} : { text }),
      },
    } satisfies Question);
    return yield* viewCut(directory, saved, cut.id);
  });

  // ── Review ──────────────────────────────────────────────────

  const compareWith = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    cut: Cut,
    against: Against,
  ) {
    const { content } = yield* readVersion(directory, cut.head);
    const context: Compare.CompareContext = {
      fps: project.fps,
      media: project.media,
      footage: yield* readAllFootage(directory, project),
    };
    const lengthOf = (of: CutContent) => Edit.layout(project.fps, of).length;
    let base: { readonly length: number; readonly differences: ReadonlyArray<Difference> };
    if (against === "footage")
      base = {
        length: Compare.footageUsed(context, content).reduce(
          (sum, media) => sum + media.duration,
          0,
        ),
        differences: Compare.compareWithFootage(context, content),
      };
    else {
      const other = yield* findCut(project, against);
      const version = yield* readVersion(directory, other.head);
      base = {
        length: lengthOf(version.content),
        differences: Compare.compareCuts(context, version.content, content),
      };
    }
    const decisions = cut.decisions.filter((decision) => decision.against === against);
    const decisionOn = (id: string) => decisions.find(({ difference }) => difference.id === id);
    const present = new Set(base.differences.map(({ id }) => id));
    const item = (difference: Difference, state: "pending" | "accepted" | "rejected") => {
      const switching = state === "rejected" ? difference.apply : difference.revert;
      const apply = (lockedShotIds: ReadonlySet<string>) =>
        attempt(() =>
          Edit.applyChanges({ media: project.media, lockedShotIds }, content, switching),
        );
      const free = apply(new Set());
      return {
        ...difference,
        state,
        lengthIfSwitched: free === null ? null : lengthOf(free),
        locked: free !== null && apply(lockedShots(cut)) === null,
      };
    };
    const items = [
      ...base.differences.map((difference) => {
        const decision = decisionOn(difference.id);
        // Accepted only for as long as it stays the change the user saw.
        const accepted =
          decision?.state === "accepted" &&
          Edit.sameValue(decision.difference.apply, difference.apply);
        return item(difference, accepted ? "accepted" : "pending");
      }),
      ...decisions
        .filter(({ state, difference }) => state === "rejected" && !present.has(difference.id))
        .map(({ difference }) => item(difference, "rejected")),
    ];
    if (against === "footage")
      items.sort(
        (left, right) =>
          project.media.findIndex(({ id }) => id === left.footage?.mediaId) -
            project.media.findIndex(({ id }) => id === right.footage?.mediaId) ||
          (left.footage?.in ?? 0) - (right.footage?.in ?? 0),
      );
    return {
      cutId: cut.id,
      against,
      baseLength: base.length,
      length: lengthOf(content),
      items,
    } satisfies Comparison;
  });

  const compare = Effect.fn("VideoEditor.compare")(function* (
    directory: string,
    cutId: string,
    against: Against,
  ) {
    const project = yield* readProject(directory);
    return yield* compareWith(directory, project, yield* findCut(project, cutId), against);
  });

  /** Together they make one version, so one undo takes them all back. */
  const decideChanges = Effect.fn("VideoEditor.decideChanges")(function* (
    directory: string,
    cutId: string,
    against: Against,
    changeIds: ReadonlyArray<string>,
    accept: boolean,
  ) {
    const { project, cut, content } = yield* openForChange(directory, cutId, USER);
    const { items } = yield* compareWith(directory, project, cut, against);
    const at = yield* now;
    let next = content;
    const made: Array<Decision> = [];
    for (const id of new Set(changeIds)) {
      const item = items.find((candidate) => candidate.id === id);
      if (item === undefined)
        return yield* failure("stale", `Change ${id} is no longer there. Compare again.`);
      const { state, lengthIfSwitched: _length, locked: _locked, ...difference } = item;
      made.push({ against, state: accept ? "accepted" : "rejected", at, difference });
      if (accept === (state !== "rejected")) continue;
      const before = next;
      next = yield* rule(() =>
        Edit.applyChanges(
          editContext(project, cut),
          before,
          (accept ? difference.apply : difference.revert).map((change) =>
            // The shot it followed may have been switched off just before.
            (change.type === "add-shot" || change.type === "move-shot") &&
            change.after !== null &&
            !before.shots.some((shot) => shot.id === change.after)
              ? { ...change, after: null }
              : change,
          ),
        ),
      );
    }
    let saved = project;
    if (next !== content) {
      const title = made.length === 1 ? `“${made[0]!.difference.title}”` : `${made.length} changes`;
      saved = yield* commit(directory, project, cut, {
        by: USER,
        summary: `${accept ? "Accepted" : "Rejected"} ${title}`,
        content: next,
      });
    }
    const decided = yield* findCut(saved, cutId);
    const others = decided.decisions.filter(
      (decision) =>
        decision.against !== against ||
        !made.some(({ difference }) => difference.id === decision.difference.id),
    );
    saved = withCut(saved, { ...decided, decisions: [...others, ...made] });
    yield* writeProject(directory, saved);
    return yield* compareWith(directory, saved, yield* findCut(saved, cutId), against);
  });

  // ── Rendering ───────────────────────────────────────────────

  const composition = Effect.fn("VideoEditor.composition")(function* (
    directory: string,
    cutId: string,
    withProposals: ReadonlyArray<string> = [],
  ) {
    const project = yield* readProject(directory);
    const cut = yield* findCut(project, cutId);
    const content = yield* contentOf(directory, project, cut, { withProposals });
    return compositionHtml(project, content, yield* readAllFootage(directory, project), 1080);
  });

  const renderFile = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    html: string,
    browserPath: string,
    outputPath: string,
    quality: "draft" | "high",
    onProgress: (progress: { readonly percent: number; readonly stage: string }) => void,
  ) {
    const token = (yield* newIds(1))("render");
    const entryFile = `.${token}.html`;
    const partial = path.join(path.dirname(outputPath), `.${token}.mp4`);
    yield* ownFolder(directory, path.basename(path.dirname(outputPath)));
    // The entry sits in the project folder because the composition's media paths are relative to it.
    return yield* fs.writeFileString(path.join(directory, entryFile), html).pipe(
      Effect.mapError(toStorageError),
      Effect.andThen(
        MediaTools.render(
          {
            projectDir: directory,
            entryFile,
            outputPath: partial,
            fps: project.fps,
            quality,
            browserPath,
          },
          onProgress,
        ).pipe(Effect.provide(services)),
      ),
      Effect.tap(() => fs.rename(partial, outputPath).pipe(Effect.mapError(toStorageError))),
      Effect.ensuring(
        Effect.all([
          Effect.ignore(fs.remove(path.join(directory, entryFile))),
          Effect.ignore(fs.remove(partial)),
        ]),
      ),
    );
  });

  const startRender = Effect.fn("VideoEditor.startRender")(function* (
    directory: string,
    request: RenderRequest,
  ) {
    const project = yield* readProject(directory);
    const cut = yield* findCut(project, request.cutId);
    const known = (yield* readJobs(directory)).find(
      (job) => job.version === cut.head && Edit.sameValue(job.request, request),
    );
    if (known !== undefined && !isFinished(known)) return known;
    if (known?.status === "done" && known.file !== undefined)
      if (yield* fs.exists(known.file).pipe(Effect.orElseSucceed(() => false))) return known;

    const exporting = request.kind === "export";
    const content = yield* contentOf(
      directory,
      project,
      cut,
      exporting ? {} : { withProposals: request.proposalIds },
    );
    if (content.shots.length === 0)
      return yield* failure("invalid_change", "The cut has no shots to render.");
    const shown: CutContent = exporting
      ? {
          ...content,
          aspect: request.aspect,
          captionStyle: {
            ...content.captionStyle,
            show: request.captions && content.captionStyle.show,
          },
        }
      : content;
    const resolution = exporting ? request.resolution : 360;
    const id = (yield* newIds(1))("job");
    const name = `${fileSafe(project.name)}-${fileSafe(cut.name)}-v${cut.head}`;
    const shape = shown.aspect.replace(":", "x");
    const outputPath = path.join(
      directory,
      exporting ? "exports" : "previews",
      exporting
        ? `${name}-${shape}-${resolution}p${request.captions ? "" : "-no-captions"}.mp4`
        : `${id}.mp4`,
    );
    const html = compositionHtml(
      project,
      shown,
      yield* readAllFootage(directory, project),
      resolution,
    );
    const job: RenderJob = {
      id,
      request,
      version: cut.head,
      startedAt: yield* now,
      status: "waiting",
      percent: 0,
      stage: "Waiting",
      ...frameSize(shown.aspect, resolution),
      length: Edit.layout(project.fps, shown).length,
    };
    const key = yield* keyOf(directory);
    let fiber: Fiber.Fiber<void> | undefined;
    const running: RunningJob = {
      job,
      finished: yield* Deferred.make<RenderJob>(),
      cancel: Effect.suspend(() => {
        const stop = fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
        // Interrupting work that never began runs none of its cleanup.
        return Effect.andThen(stop, () =>
          isFinished(running.job) ? Effect.void : finish(stopped()),
        );
      }),
    };
    const projectJobs = jobs.get(key) ?? new Map<string, RunningJob>();
    jobs.set(key, projectJobs.set(id, running));
    yield* writeRecord(directory, "jobs", id, job);

    const update = (change: Partial<RenderJob>) => {
      running.job = { ...running.job, ...change };
    };
    const stopped = () =>
      asked
        ? { ...CANCELLED, error: "Cancelled before the app had the download that rendering needs." }
        : CANCELLED;
    let announced = 0;
    const finish = Effect.fnUntraced(function* (change: Partial<RenderJob>) {
      update(change);
      yield* Effect.ignore(writeRecord(directory, "jobs", id, running.job));
      yield* Deferred.succeed(running.finished, running.job);
      yield* announce(directory);
    });
    let asked = false;
    const getBrowser = Effect.gen(function* () {
      if ((yield* browser.state).status !== "ready") {
        asked = true;
        update({ stage: NEEDS_RENDERER });
        yield* announce(directory);
      }
      const executable = yield* browser.executable;
      asked = false;
      update({ stage: "Waiting" });
      return executable;
    });
    const work = Effect.fnUntraced(function* (browserPath: string) {
      update({ status: "running", stage: "Starting" });
      yield* announce(directory);
      const tick = (progress: { readonly percent: number; readonly stage: string }) => {
        update(progress);
        // Whole percents are enough for a progress bar.
        if (Math.floor(progress.percent) === announced) return;
        announced = Math.floor(progress.percent);
        revisions.set(key, (revisions.get(key) ?? 0) + 1);
        PubSub.publishUnsafe(changed, key);
      };
      const quality = exporting ? "high" : "draft";
      const { warnings } = yield* renderFile(
        directory,
        project,
        html,
        browserPath,
        outputPath,
        quality,
        tick,
      );
      const facts = yield* MediaTools.probe(outputPath).pipe(Effect.provide(services));
      const { size } = yield* fs.stat(outputPath).pipe(Effect.mapError(toStorageError));
      yield* finish({
        status: "done",
        percent: 100,
        stage: "Done",
        file: outputPath,
        bytes: Number(size),
        warnings,
        length: facts.duration,
      });
    });
    fiber = yield* getBrowser.pipe(
      Effect.flatMap((browserPath) => oneRender.withPermit(work(browserPath))),
      Effect.catch((error) => finish({ status: "failed", stage: "Failed", error: error.message })),
      Effect.onInterrupt(() => finish(stopped())),
      Effect.forkIn(scope),
    );
    return running.job;
  });

  const findJob = Effect.fnUntraced(function* (directory: string, jobId: string) {
    const running = jobs.get(yield* keyOf(directory))?.get(jobId);
    if (running !== undefined) return running;
    const saved = (yield* readJobs(directory)).find(({ id }) => id === jobId);
    if (saved === undefined)
      return yield* failure("not_found", `No render ${jobId} in this project.`);
    return { job: saved, finished: undefined, cancel: Effect.void };
  });
  const cancelRender = Effect.fn("VideoEditor.cancelRender")(function* (
    directory: string,
    jobId: string,
  ) {
    const running = yield* findJob(directory, jobId);
    if (!isFinished(running.job)) yield* running.cancel;
    return running.job;
  });
  const awaitRender = Effect.fn("VideoEditor.awaitRender")(function* (
    directory: string,
    jobId: string,
  ) {
    const running = yield* findJob(directory, jobId);
    return running.finished === undefined ? running.job : yield* Deferred.await(running.finished);
  });

  yield* browser.changes.pipe(
    Stream.runForEach(() =>
      Effect.forEach(jobs, ([key, projectJobs]) =>
        [...projectJobs.values()].some(({ job }) => !isFinished(job)) ? announce(key) : Effect.void,
      ),
    ),
    Effect.forkIn(scope),
  );

  const serial =
    <Args extends ReadonlyArray<unknown>, A>(
      operation: (directory: string, ...args: Args) => Operation<A>,
    ) =>
    (directory: string, ...args: Args) =>
      changing(directory, operation(directory, ...args));
  const steady =
    <Args extends ReadonlyArray<unknown>, A>(
      operation: (directory: string, ...args: Args) => Operation<A>,
    ) =>
    (directory: string, ...args: Args) =>
      exclusive(directory, operation(directory, ...args));

  return VideoEditor.of({
    find,
    create: serial(create),
    read: steady(viewProject),
    watch,
    inspect: Effect.fn("VideoEditor.inspect")((file: string) =>
      MediaTools.probe(file).pipe(Effect.provide(services)),
    ),
    importMedia,
    readFootage,
    describeFootage: serial(describeFootage),
    frame,
    peaks,
    openCut: serial(openCut),
    renameCut: serial((directory, cutId: string, name: string) =>
      updateCut(directory, cutId, (cut) => ({ ...cut, name })),
    ),
    readCut: steady((directory, cutId: string, options?: CutOptions) =>
      Effect.flatMap(readProject(directory), (project) =>
        viewCut(directory, project, cutId, options),
      ),
    ),
    edit: serial(edit),
    undo: serial((directory, cutId: string, by: Author) => travel(directory, cutId, by, "undo")),
    redo: serial((directory, cutId: string, by: Author) => travel(directory, cutId, by, "redo")),
    lock: serial(lock),
    unlock: serial((directory, cutId: string, shotId: string) =>
      updateCut(directory, cutId, (cut) => ({
        ...cut,
        locks: cut.locks.filter((entry) => entry.shotId !== shotId),
      })),
    ),
    bringIntoMain: serial(bringIntoMain),
    versions: steady(versions),
    restoreVersion: serial(restoreVersion),
    nameVersion: serial((directory, cutId: string, version: number, label: string) =>
      updateCut(directory, cutId, (cut) => ({
        ...cut,
        named: [...cut.named.filter((named) => named.version !== version), { version, label }],
      })),
    ),
    propose: serial(propose),
    proposals: steady((directory, cutId: string) =>
      allProposals(directory).pipe(
        Effect.map((all) => all.filter((proposal) => proposal.cutId === cutId)),
      ),
    ),
    decideProposal: serial(decideProposal),
    ask: serial(ask),
    answerQuestion: serial(answerQuestion),
    compare: steady(compare),
    decideChanges: serial(decideChanges),
    composition: steady(composition),
    startRender: serial(startRender),
    cancelRender,
    awaitRender,
    installRenderer: browser.install,
    cancelRendererInstall: browser.cancelInstall,
  });
});

export const layer = Layer.effect(VideoEditor, make);
