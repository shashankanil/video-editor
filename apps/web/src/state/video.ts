import { createVideoEnvironmentAtoms } from "@t3tools/client-runtime/state/video";

import { connectionAtomRuntime } from "../connection/runtime";

export const videoEnvironment = createVideoEnvironmentAtoms(connectionAtomRuntime);
