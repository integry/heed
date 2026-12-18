import { createApp } from "./app.js";
import type { AppEnv } from "./app.js";
import { googleAllowlistAuth, openAuthOptions } from "./auth.js";
import type { AuthEnv } from "./auth.js";
import { openAttachmentAllowance } from "./attachment-limits.js";
import type { AttachmentLimitsEnv } from "./attachment-limits.js";
import { r2Attachments } from "./attachment-storage.js";
import { basicLimits } from "./basic-limits.js";
import type { BasicLimitsEnv } from "./basic-limits.js";
import { envKeys } from "./command-provider.js";
import type { EnvKeysEnv } from "./command-provider.js";
import { envJudge, noUsage } from "./seams.js";
import type { JudgeEnv } from "./seams.js";
import { envUnwantedCheck } from "./unwanted-providers.js";
import type { UnwantedCheckEnv } from "./unwanted-providers.js";

export { Workspace } from "./workspace.js";

export default createApp<
  AppEnv &
    AuthEnv &
    BasicLimitsEnv &
    EnvKeysEnv &
    JudgeEnv &
    UnwantedCheckEnv &
    AttachmentLimitsEnv & { ATTACHMENTS?: R2Bucket }
>(
  (env, context) => ({
    auth: googleAllowlistAuth(env),
    limits: basicLimits(env, context),
    usage: noUsage,
    keys: envKeys(env),
    judge: envJudge(env),
    unwanted: envUnwantedCheck(env),
    ...(env.ATTACHMENTS && {
      attachments: r2Attachments(env.ATTACHMENTS),
      attachmentAllowance: () => openAttachmentAllowance(env),
    }),
  }),
  openAuthOptions,
);
