import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
} from "./auth.ts";

/** The calls name a folder on the host, so reading one takes what reading any file there takes. */
export const VIDEO_READ_RPC_SCOPES = {
  "video.find": AuthFilesystemReadScope,
  "video.watch": AuthFilesystemReadScope,
  "video.readFootage": AuthFilesystemReadScope,
  "video.frame": AuthFilesystemReadScope,
  "video.peaks": AuthFilesystemReadScope,
  "video.readCut": AuthFilesystemReadScope,
  "video.versions": AuthFilesystemReadScope,
  "video.proposals": AuthFilesystemReadScope,
  "video.compare": AuthFilesystemReadScope,
  "video.composition": AuthFilesystemReadScope,
} as const satisfies Record<`video.${string}`, AuthEnvironmentScope>;

/** An edit changes the film as an agent's turn does, so it takes the right to run one. */
export const VIDEO_WRITE_RPC_SCOPES = {
  "video.create": AuthOrchestrationOperateScope,
  "video.importMedia": AuthOrchestrationOperateScope,
  "video.openCut": AuthOrchestrationOperateScope,
  "video.renameCut": AuthOrchestrationOperateScope,
  "video.edit": AuthOrchestrationOperateScope,
  "video.undo": AuthOrchestrationOperateScope,
  "video.redo": AuthOrchestrationOperateScope,
  "video.setLock": AuthOrchestrationOperateScope,
  "video.bringIntoMain": AuthOrchestrationOperateScope,
  "video.restoreVersion": AuthOrchestrationOperateScope,
  "video.nameVersion": AuthOrchestrationOperateScope,
  "video.decideProposal": AuthOrchestrationOperateScope,
  "video.decideChanges": AuthOrchestrationOperateScope,
  "video.answerQuestion": AuthOrchestrationOperateScope,
  "video.startRender": AuthOrchestrationOperateScope,
  "video.cancelRender": AuthOrchestrationOperateScope,
  "video.installRenderer": AuthOrchestrationOperateScope,
  "video.cancelRendererInstall": AuthOrchestrationOperateScope,
} as const satisfies Record<`video.${string}`, AuthEnvironmentScope>;
