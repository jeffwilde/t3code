import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * This host's step of an ask-first deploy: the owner approved a merge, so the server tells the
 * installation's deploy service (which reads `deploy.approvalsDir`) that it may deploy that
 * revision. Callers pass only a merge commit the server produced itself, never an agent's word.
 */

const REVISION = /^[0-9a-f]{40}$/;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export class DeployApprovalError extends Schema.TaggedError<DeployApprovalError>()(
  "DeployApprovalError",
  { reason: Schema.Literals(["invalid-revision", "write-failed"]) },
) {
  override get message(): string {
    return this.reason === "invalid-revision"
      ? "The revision to approve is not a full commit id."
      : "This host could not record the deploy approval.";
  }
}

export const writeDeployApproval = Effect.fn("RepairHandOff.writeDeployApproval")(
  function* (input: {
    readonly approvalsDir: string;
    readonly revision: string;
    readonly operationId: string;
  }) {
    if (!REVISION.test(input.revision)) {
      return yield* new DeployApprovalError({ reason: "invalid-revision" });
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const approvedAt = DateTime.formatIso(yield* DateTime.now);
    const target = path.join(input.approvalsDir, `${input.revision}.json`);
    // Same directory, then rename: the deploy service never reads a partial file.
    const temporary = path.join(input.approvalsDir, `.${input.revision}.json.tmp`);
    yield* encodeJson({
      revision: input.revision,
      approvedAt,
      operationId: input.operationId,
    }).pipe(
      Effect.flatMap((json) => fs.writeFileString(temporary, `${json}\n`, { mode: 0o600 })),
      Effect.andThen(fs.rename(temporary, target)),
      Effect.mapError(() => new DeployApprovalError({ reason: "write-failed" })),
    );
    return target;
  },
);
