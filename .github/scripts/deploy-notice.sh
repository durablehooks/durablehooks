#!/usr/bin/env bash
# Prints a deploy's notice, `DeployStarted` or `DeployEnded`, in the JSON
# form a notice has on the notices queue (`Schema.toCodecJson(Notice)`,
# contexts/notices/src/domain/Notice.ts), for deploy.yml to put on the queue
# over Cloudflare's API. The notifier words it and posts it to the channel
# operators chose; CI holds neither Slack's token nor a channel.
#
#   deploy-notice.sh started
#   deploy-notice.sh ended
#
# Every value comes from the environment and the JSON is built by `jq`, so
# a commit message cannot become a command or break the JSON:
#
#   STAGE     the stage deployed, `prod`
#   SHA       the commit; its first seven characters are sent
#   SUBJECT   the first line of its message
#   ACTOR     who pushed it
#   RUN_ID    the workflow run's ID, which a deploy's two notices share
#   RUN_URL   the run's page
#   AT        when, as ISO 8601 in UTC
#   OUTCOME   ended only: the deploy step's outcome, `success`, `failure`,
#             or anything else (`skipped`, `cancelled`, none) for not run
#   HINT      ended only: `cloudflare-refused`, or empty
#
# adapters/notices-queue/test/DeployNotice.test.ts runs this and decodes
# what it prints as the notifier does, so the two cannot drift apart.
set -euo pipefail

case "${1:-}" in
  started) tag=DeployStarted ;;
  ended) tag=DeployEnded ;;
  *)
    echo "usage: deploy-notice.sh started|ended" >&2
    exit 2
    ;;
esac

case "${OUTCOME:-}" in
  success) outcome=succeeded ;;
  failure) outcome=failed ;;
  *) outcome=skipped ;;
esac

# GitHub reuses RUN_ID for retries. Keep the original first-attempt key
# so a deployment can finish a thread opened before this change.
attempt_id="$RUN_ID"
if [[ "${GITHUB_RUN_ATTEMPT:-1}" != 1 ]]; then
  attempt_id="$RUN_ID:$GITHUB_RUN_ATTEMPT"
fi

jq -cn \
  --arg tag "$tag" \
  --arg stage "$STAGE" \
  --arg runId "$attempt_id" \
  --arg runUrl "$RUN_URL" \
  --arg commit "${SHA:0:7}" \
  --arg subject "$SUBJECT" \
  --arg actor "$ACTOR" \
  --arg at "$AT" \
  --arg outcome "$outcome" \
  --arg hint "${HINT:-}" \
  '{ _tag: $tag, stage: $stage, runId: $runId, runUrl: $runUrl,
     commit: $commit, subject: $subject, actor: $actor, at: $at }
   + if $tag == "DeployEnded"
     then { outcome: $outcome, hint: (if $hint == "" then null else $hint end) }
     else {} end'
