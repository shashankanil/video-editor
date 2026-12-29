/** Every operation on a project folder. Agents and the UI share it, so locks and history hold for both. */
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { compositionHtml } from "./composition.ts";
import * as Edit from "./edit.ts";
import { VideoEditorError } from "./errors.ts";
import * as MediaTools from "./mediaTools.ts";
import {
  type Author,
  Canvas,
  type Change,
  type Cut,
  EMPTY_CUT,
  FORMAT_VERSION,
  type Media,
  Project,
  Proposal,
  Version,
} from "./model.ts";

export interface ProjectState {
  readonly project: Project;
  readonly cut: Cut;
  readonly timeline: Edit.Timeline;
  readonly pending: ReadonlyArray<Proposal>;
}

export interface RenderedVideo extends MediaTools.MediaFacts {
  /** Absolute. */
  readonly path: string;
  readonly version: number;
  readonly warnings: ReadonlyArray<string>;
}

export type RenderKind =
  | { readonly kind: "export" }
  /** Quick and rough, as the cut would be with `proposalIds` applied. */
  | { readonly kind: "preview"; readonly proposalIds?: ReadonlyArray<string> };

export interface RenderProgress {
  readonly percent: number;
  readonly stage: string;
}

type Operation<A> = Effect.Effect<A, VideoEditorError>;

/** `directory` is always the absolute path of a project folder. */
export class VideoEditor extends Context.Service<
  VideoEditor,
  {
    readonly create: (directory: string, name: string, canvas: Canvas) => Operation<ProjectState>;
    readonly read: (directory: string) => Operation<ProjectState>;
    readonly importMedia: (directory: string, source: string) => Operation<Media>;
    /** Saves each proposal for review. The cut does not change. */
    readonly propose: (
      directory: string,
      by: Author,
      proposals: ReadonlyArray<{
        readonly summary: string;
        readonly changes: ReadonlyArray<Change>;
      }>,
    ) => Operation<ReadonlyArray<Proposal>>;
    readonly proposals: (directory: string) => Operation<ReadonlyArray<Proposal>>;
    readonly apply: (directory: string, proposalId: string, by: Author) => Operation<ProjectState>;
    readonly reject: (
      directory: string,
      proposalId: string,
      reason?: string,
    ) => Operation<Proposal>;
    /** Changes the cut without a proposal: for the user's own edits. */
    readonly edit: (
      directory: string,
      by: Author,
      summary: string,
      changes: ReadonlyArray<Change>,
    ) => Operation<ProjectState>;
    readonly undo: (directory: string) => Operation<ProjectState>;
    readonly redo: (directory: string) => Operation<ProjectState>;
    readonly history: (directory: string) => Operation<ReadonlyArray<Omit<Version, "cut">>>;
    readonly lock: (
      directory: string,
      shotId: string,
      by: Author,
      reason?: string,
    ) => Operation<Project>;
    /** Only for the user: callers must not offer it to agents. */
    readonly unlock: (directory: string, shotId: string) => Operation<Project>;
    /** The page `<hyperframes-player>` shows, served from the project folder. */
    readonly composition: (
      directory: string,
      proposalIds?: ReadonlyArray<string>,
    ) => Operation<string>;
    /** Facts about a file, imported or not. */
    readonly inspect: (file: string) => Operation<MediaTools.MediaFacts>;
    /**
     * Renders one at a time, and keeps going when the caller stops waiting. Asking again for the
     * same cut joins the running render, or returns the file it made.
     */
    readonly render: (directory: string, request: RenderKind) => Operation<RenderedVideo>;
    /** How far that render is, or undefined when it is not running. */
    readonly renderProgress: (
      directory: string,
      request: RenderKind,
    ) => Operation<RenderProgress | undefined>;
    readonly cancelRender: (directory: string, request: RenderKind) => Operation<void>;
  }
>()("@editor/video/VideoEditor") {}

const decodeProject = Schema.decodeUnknownEffect(Schema.fromJsonString(Project));
const decodeVersion = Schema.decodeUnknownEffect(Schema.fromJsonString(Version));
const decodeProposal = Schema.decodeUnknownEffect(Schema.fromJsonString(Proposal));
const decodeCanvas = Schema.decodeUnknownEffect(Canvas);

const toStorageError = (cause: { readonly message: string }) =>
  new VideoEditorError({ code: "storage_failed", message: cause.message });

const isEditError = Schema.is(Edit.EditError);

/** Runs a pure edit rule, turning what it throws into a typed failure. */
const rule = <A>(evaluate: () => A): Operation<A> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(evaluate());
    } catch (error) {
      if (isEditError(error))
        return Effect.fail(new VideoEditorError({ code: error.code, message: error.message }));
      throw error;
    }
  });

const fileSafe = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(-60) || "media";

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<string>();
  const oneRender = yield* Semaphore.make(1);
  const renders = new Map<
    string,
    { progress: RenderProgress; readonly fiber: Fiber.Fiber<RenderedVideo, VideoEditorError> }
  >();
  const services = Context.make(FileSystem.FileSystem, fs).pipe(
    Context.add(Path.Path, path),
    Context.add(ChildProcessSpawner.ChildProcessSpawner, spawner),
  );

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const newIds = Effect.fnUntraced(function* (count: number) {
    const ids = yield* Effect.all(Array.from({ length: count }, () => random.uuidV4()));
    return (prefix: string) => `${prefix}_${ids.pop()!.replaceAll("-", "").slice(0, 12)}`;
  });

  const projectFile = (directory: string) => path.join(directory, "project.json");
  const versionFile = (directory: string, id: number) =>
    path.join(directory, "versions", `${id}.json`);
  const proposalFile = (directory: string, id: string) =>
    path.join(directory, "proposals", `${id}.json`);

  /** Refuses a folder that a link points elsewhere: a caller may only be allowed to write here. */
  const ownFolder = Effect.fnUntraced(function* (directory: string, name: string) {
    const folder = path.join(directory, name);
    yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.mapError(toStorageError));
    const [root, actual] = yield* Effect.all([fs.realPath(directory), fs.realPath(folder)]).pipe(
      Effect.mapError(toStorageError),
    );
    if (actual !== path.join(root, name))
      return yield* new VideoEditorError({
        code: "invalid_project",
        message: `${folder} is a link to another folder.`,
      });
    return folder;
  });

  const writeJson = (filePath: string, value: unknown) =>
    writeFileStringAtomically({
      filePath,
      contents: `${JSON.stringify(value, null, 2)}\n`,
    }).pipe(Effect.provide(services), Effect.mapError(toStorageError));

  const damaged = (file: string) => (cause: { readonly message: string }) =>
    new VideoEditorError({
      code: "invalid_project",
      message: `${file} is damaged or from a newer version of the app: ${cause.message}`,
    });

  const readProject = Effect.fnUntraced(function* (directory: string) {
    const file = projectFile(directory);
    const text = yield* fs.readFileString(file).pipe(
      Effect.mapError(
        (cause) =>
          new VideoEditorError({
            code: "not_found",
            message: `${directory} is not a video project: it has no project.json.`,
            cause,
          }),
      ),
    );
    return yield* decodeProject(text).pipe(Effect.mapError(damaged(file)));
  });

  const readVersion = Effect.fnUntraced(function* (directory: string, id: number) {
    const file = versionFile(directory, id);
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(damaged(file)));
    return yield* decodeVersion(text).pipe(Effect.mapError(damaged(file)));
  });

  const readProposal = Effect.fnUntraced(function* (directory: string, id: string) {
    const missing = new VideoEditorError({
      code: "not_found",
      message: `No proposal ${id} in this project.`,
    });
    if (!/^proposal_[a-z0-9]+$/.test(id)) return yield* missing;
    const file = proposalFile(directory, id);
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(() => missing));
    return yield* decodeProposal(text).pipe(Effect.mapError(damaged(file)));
  });

  const readProposals = Effect.fnUntraced(function* (directory: string) {
    const folder = path.join(directory, "proposals");
    if (!(yield* fs.exists(folder).pipe(Effect.mapError(toStorageError)))) return [];
    const names = yield* fs.readDirectory(folder).pipe(Effect.mapError(toStorageError));
    const all = yield* Effect.forEach(
      names.filter((name) => name.endsWith(".json")),
      (name) => readProposal(directory, name.slice(0, -".json".length)),
      { concurrency: 8 },
    );
    return all.toSorted(
      (left, right) => left.at.localeCompare(right.at) || left.order - right.order,
    );
  });

  const state = Effect.fnUntraced(function* (directory: string, project: Project) {
    const { cut } = yield* readVersion(directory, project.head);
    const pending = (yield* readProposals(directory)).filter(({ status }) => status === "pending");
    return { project, cut, timeline: Edit.layout(project.canvas, cut), pending };
  });

  const lockedShots = (project: Project) => new Set(project.locks.map(({ shotId }) => shotId));
  const editContext = (project: Project): Edit.EditContext => ({
    media: project.media,
    lockedShotIds: lockedShots(project),
  });

  /** One change at a time per project folder, however its path is spelled. */
  const exclusive = <A>(directory: string, operation: Operation<A>): Operation<A> =>
    fs.realPath(directory).pipe(
      Effect.orElseSucceed(() => path.resolve(directory)),
      Effect.flatMap((key) => locks.withLock(key, operation)),
    );

  /** The version is on disk before project.json points at it, so a crash never leaves a gap. */
  const commit = Effect.fnUntraced(function* (
    directory: string,
    project: Project,
    version: Pick<Version, "by" | "summary" | "cut" | "proposalId">,
  ) {
    const id = project.lastVersion + 1;
    yield* ownFolder(directory, "versions");
    yield* writeJson(versionFile(directory, id), {
      id,
      parent: project.head,
      at: yield* now,
      ...version,
    } satisfies Version);
    const next: Project = { ...project, head: id, lastVersion: id, redo: [] };
    yield* writeJson(projectFile(directory), next);
    return next;
  });

  const assertPending = (proposal: Proposal) =>
    proposal.status === "pending"
      ? Effect.void
      : Effect.fail(
          new VideoEditorError({
            code: "already_decided",
            message: `Proposal ${proposal.id} was already ${proposal.status}.`,
          }),
        );

  const applyTo = (project: Project, cut: Cut, proposal: Proposal) =>
    rule(() => {
      // Locks first: the refusal the caller can act on.
      const next = Edit.applyChanges(editContext(project), cut, proposal.changes);
      const stale = !Edit.sameValue(Edit.overwritten(cut, proposal.changes), proposal.before);
      return { next, stale };
    }).pipe(
      Effect.flatMap(({ next, stale }) =>
        stale
          ? Effect.fail(
              new VideoEditorError({
                code: "stale_proposal",
                message: `Proposal ${proposal.id} changes something that was edited after it was made. Read the cut and propose again.`,
              }),
            )
          : Effect.succeed(next),
      ),
    );

  const create = Effect.fn("VideoEditor.create")(function* (
    directory: string,
    name: string,
    canvas: Canvas,
  ) {
    yield* decodeCanvas(canvas).pipe(
      Effect.mapError(
        (cause) => new VideoEditorError({ code: "invalid_project", message: cause.message }),
      ),
    );
    const entries = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
    if (entries.length > 0)
      return yield* new VideoEditorError({
        code: "invalid_project",
        message: `${directory} is not empty. Choose a new folder.`,
      });
    const at = yield* now;
    const project: Project = {
      formatVersion: FORMAT_VERSION,
      id: (yield* newIds(1))("project"),
      name,
      createdAt: at,
      canvas,
      media: [],
      locks: [],
      head: 0,
      lastVersion: 0,
      redo: [],
    };
    yield* writeJson(versionFile(directory, 0), {
      id: 0,
      parent: null,
      at,
      by: { kind: "user" },
      summary: "New project",
      cut: EMPTY_CUT,
    } satisfies Version);
    yield* writeJson(projectFile(directory), project);
    return yield* state(directory, project);
  });

  const read = Effect.fn("VideoEditor.read")(function* (directory: string) {
    return yield* state(directory, yield* readProject(directory));
  });

  const proposals = Effect.fn("VideoEditor.proposals")(function* (directory: string) {
    yield* readProject(directory);
    return yield* readProposals(directory);
  });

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
    yield* exclusive(
      directory,
      Effect.gen(function* () {
        const project = yield* readProject(directory);
        yield* writeJson(projectFile(directory), { ...project, media: [...project.media, media] });
      }),
    );
    return media;
  });

  const propose = Effect.fn("VideoEditor.propose")(function* (
    directory: string,
    by: Author,
    proposals: ReadonlyArray<{ readonly summary: string; readonly changes: ReadonlyArray<Change> }>,
  ) {
    const project = yield* readProject(directory);
    const { cut } = yield* readVersion(directory, project.head);
    const at = yield* now;
    const newId = yield* newIds(
      proposals.reduce((count, { changes }) => count + changes.length + 1, 0),
    );
    // Check all of them before saving any.
    const made = yield* Effect.forEach(proposals, ({ summary, changes: requested }, order) =>
      rule((): Proposal => {
        if (requested.length === 0)
          throw new Edit.EditError({
            code: "invalid_change",
            message: `"${summary}" has no changes.`,
          });
        const changes = Edit.assignIds(requested, newId);
        Edit.applyChanges(editContext(project), cut, changes);
        const before = Edit.overwritten(cut, changes);
        return {
          id: newId("proposal"),
          order,
          summary,
          by,
          at,
          changes,
          before,
          status: "pending",
        };
      }),
    );
    yield* ownFolder(directory, "proposals");
    yield* Effect.forEach(made, (proposal) =>
      writeJson(proposalFile(directory, proposal.id), proposal),
    );
    return made;
  });

  const apply = Effect.fn("VideoEditor.apply")(function* (
    directory: string,
    proposalId: string,
    by: Author,
  ) {
    const project = yield* readProject(directory);
    const proposal = yield* readProposal(directory, proposalId);
    yield* assertPending(proposal);
    const { cut } = yield* readVersion(directory, project.head);
    const next = yield* applyTo(project, cut, proposal);
    const saved = yield* commit(directory, project, {
      by,
      summary: proposal.summary,
      proposalId,
      cut: next,
    });
    yield* writeJson(proposalFile(directory, proposalId), {
      ...proposal,
      status: "applied",
      decidedAt: yield* now,
      appliedVersion: saved.head,
    } satisfies Proposal);
    return yield* state(directory, saved);
  });

  const reject = Effect.fn("VideoEditor.reject")(function* (
    directory: string,
    proposalId: string,
    reason?: string,
  ) {
    const proposal = yield* readProposal(directory, proposalId);
    yield* assertPending(proposal);
    const rejected: Proposal = {
      ...proposal,
      status: "rejected",
      decidedAt: yield* now,
      ...(reason === undefined ? {} : { reason }),
    };
    yield* writeJson(proposalFile(directory, proposalId), rejected);
    return rejected;
  });

  const edit = Effect.fn("VideoEditor.edit")(function* (
    directory: string,
    by: Author,
    summary: string,
    requested: ReadonlyArray<Change>,
  ) {
    const project = yield* readProject(directory);
    const { cut } = yield* readVersion(directory, project.head);
    const newId = yield* newIds(requested.length);
    const next = yield* rule(() =>
      Edit.applyChanges(editContext(project), cut, Edit.assignIds(requested, newId)),
    );
    return yield* state(directory, yield* commit(directory, project, { by, summary, cut: next }));
  });

  /** Undo and redo move `head`; no version is lost. */
  const travel = Effect.fn("VideoEditor.travel")(function* (
    directory: string,
    direction: "undo" | "redo",
  ) {
    const project = yield* readProject(directory);
    const current = yield* readVersion(directory, project.head);
    const target = direction === "undo" ? current.parent : (project.redo.at(-1) ?? null);
    if (target === null)
      return yield* new VideoEditorError({
        code: "nothing_to_undo",
        message: `There is nothing to ${direction}.`,
      });
    const { cut } = yield* readVersion(directory, target);
    const blocked = Edit.lockedShotDifference(lockedShots(project), current.cut, cut);
    if (blocked !== undefined)
      return yield* new VideoEditorError({
        code: "shot_locked",
        message: `This ${direction} would change shot ${blocked}, which is locked. Only the user can unlock it.`,
      });
    const next: Project = {
      ...project,
      head: target,
      redo: direction === "undo" ? [...project.redo, project.head] : project.redo.slice(0, -1),
    };
    yield* writeJson(projectFile(directory), next);
    return yield* state(directory, next);
  });

  const history = Effect.fn("VideoEditor.history")(function* (directory: string) {
    const project = yield* readProject(directory);
    const versions: Array<Omit<Version, "cut">> = [];
    for (let id: number | null = project.head; id !== null;) {
      const { cut: _cut, ...version }: Version = yield* readVersion(directory, id);
      versions.push(version);
      id = version.parent;
    }
    return versions;
  });

  const lock = Effect.fn("VideoEditor.lock")(function* (
    directory: string,
    shotId: string,
    by: Author,
    reason?: string,
  ) {
    const project = yield* readProject(directory);
    const { cut } = yield* readVersion(directory, project.head);
    if (!cut.shots.some(({ id }) => id === shotId))
      return yield* new VideoEditorError({
        code: "not_found",
        message: `No shot ${shotId} in the current cut.`,
      });
    if (lockedShots(project).has(shotId)) return project;
    const entry = { shotId, by, at: yield* now, ...(reason === undefined ? {} : { reason }) };
    const next: Project = { ...project, locks: [...project.locks, entry] };
    yield* writeJson(projectFile(directory), next);
    return next;
  });

  const unlock = Effect.fn("VideoEditor.unlock")(function* (directory: string, shotId: string) {
    const project = yield* readProject(directory);
    const next: Project = {
      ...project,
      locks: project.locks.filter((entry) => entry.shotId !== shotId),
    };
    yield* writeJson(projectFile(directory), next);
    return next;
  });

  const cutWith = Effect.fnUntraced(function* (
    directory: string,
    proposalIds: ReadonlyArray<string>,
  ) {
    const project = yield* readProject(directory);
    let { cut } = yield* readVersion(directory, project.head);
    for (const id of proposalIds) {
      const proposal = yield* readProposal(directory, id);
      yield* assertPending(proposal);
      cut = yield* applyTo(project, cut, proposal);
    }
    return { project, cut };
  });

  const renderTo = Effect.fnUntraced(function* (
    directory: string,
    { project, cut }: { readonly project: Project; readonly cut: Cut },
    outputPath: string,
    quality: "draft" | "high",
    onProgress: (progress: RenderProgress) => void,
  ) {
    if (cut.shots.length === 0)
      return yield* new VideoEditorError({
        code: "invalid_change",
        message: "The cut has no shots to render.",
      });
    const token = (yield* newIds(1))("render");
    const entryFile = `.${token}.html`;
    const partial = path.join(path.dirname(outputPath), `.${token}.mp4`);
    // The entry sits in the project folder because the composition's media paths are relative to it.
    yield* ownFolder(directory, path.basename(path.dirname(outputPath)));
    const { warnings } = yield* fs
      .writeFileString(path.join(directory, entryFile), compositionHtml(project, cut))
      .pipe(
        Effect.mapError(toStorageError),
        Effect.andThen(
          MediaTools.render(
            {
              projectDir: directory,
              entryFile,
              outputPath: partial,
              fps: project.canvas.fps,
              quality,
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
    const facts = yield* MediaTools.probe(outputPath).pipe(Effect.provide(services));
    return { path: outputPath, version: project.head, warnings, ...facts };
  });

  const composition = Effect.fn("VideoEditor.composition")(function* (
    directory: string,
    proposalIds: ReadonlyArray<string> = [],
  ) {
    const { project, cut } = yield* cutWith(directory, proposalIds);
    return compositionHtml(project, cut);
  });

  /** A version and its proposals never change, so they name the finished file too. */
  const describeRender = Effect.fnUntraced(function* (directory: string, request: RenderKind) {
    const proposalIds = request.kind === "preview" ? (request.proposalIds ?? []) : [];
    const wanted = yield* cutWith(directory, proposalIds);
    const { name, head } = wanted.project;
    const outputPath =
      request.kind === "export"
        ? path.join(directory, "exports", `${fileSafe(name)}-v${head}.mp4`)
        : path.join(directory, "previews", `${[`v${head}`, ...proposalIds].join("-with-")}.mp4`);
    return { wanted, outputPath };
  });

  const render = Effect.fn("VideoEditor.render")(function* (
    directory: string,
    request: RenderKind,
  ) {
    const { wanted, outputPath } = yield* describeRender(directory, request);
    const known = renders.get(outputPath);
    if (known !== undefined) {
      const finished = known.fiber.pollUnsafe();
      const usable =
        finished === undefined ||
        (Exit.isSuccess(finished) &&
          (yield* fs.exists(outputPath).pipe(Effect.orElseSucceed(() => false))));
      if (usable) return yield* Fiber.join(known.fiber);
    }
    const quality = request.kind === "export" ? "high" : "draft";
    const fiber = yield* renderTo(directory, wanted, outputPath, quality, (progress) => {
      const job = renders.get(outputPath);
      if (job !== undefined) job.progress = progress;
    }).pipe(oneRender.withPermit, Effect.forkIn(scope));
    renders.set(outputPath, { progress: { percent: 0, stage: "Waiting" }, fiber });
    return yield* Fiber.join(fiber);
  });

  const renderProgress = Effect.fn("VideoEditor.renderProgress")(function* (
    directory: string,
    request: RenderKind,
  ) {
    const job = renders.get((yield* describeRender(directory, request)).outputPath);
    return job?.fiber.pollUnsafe() === undefined ? job?.progress : undefined;
  });

  const cancelRender = Effect.fn("VideoEditor.cancelRender")(function* (
    directory: string,
    request: RenderKind,
  ) {
    const job = renders.get((yield* describeRender(directory, request)).outputPath);
    if (job !== undefined) yield* Fiber.interrupt(job.fiber);
  });

  const inspect = Effect.fn("VideoEditor.inspect")((file: string) =>
    MediaTools.probe(file).pipe(Effect.provide(services)),
  );

  const serial =
    <Args extends ReadonlyArray<unknown>, A>(
      operation: (directory: string, ...args: Args) => Operation<A>,
    ) =>
    (directory: string, ...args: Args) =>
      exclusive(directory, operation(directory, ...args));

  return VideoEditor.of({
    create: serial(create),
    read: serial(read),
    importMedia,
    propose: serial(propose),
    proposals,
    apply: serial(apply),
    reject: serial(reject),
    edit: serial(edit),
    undo: serial((directory) => travel(directory, "undo")),
    redo: serial((directory) => travel(directory, "redo")),
    history,
    lock: serial(lock),
    unlock: serial(unlock),
    composition,
    inspect,
    render,
    renderProgress,
    cancelRender,
  });
});

export const layer = Layer.effect(VideoEditor, make);
