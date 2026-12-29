import type { QuestionView } from "@editor/video-contract/views";
import { formatDuration, formatLength } from "@t3tools/client-runtime/video";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useState } from "react";

import type { PendingUserInput } from "~/session-logic";

import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { WatchFileButton } from "./WatchFile";
import { useVideoActions, useVideoThread, type VideoThread } from "./videoThread";

/** What the agent left to the user about the cut, or null. */
export function useVideoQuestion(): QuestionView | null {
  return useVideoThread()?.cut?.question ?? null;
}

/** What to write in a video project's thread; null elsewhere. */
export function useVideoPlaceholder(): string | null {
  const gt = useGT();
  const video = useVideoThread();
  if (video === null) return null;
  if (video.cut === null) return gt`Say what you want made from this footage`;
  if (video.cut.question !== null) return gt`Or type your own answer`;
  return video.working
    ? gt`Steer the edit while it works`
    : gt`Ask for a change, or @ a shot, time or words`;
}

/** T3's question panel, filled from the cut. Each answer says how long the film would be. */
export function VideoQuestionPanel() {
  const video = useVideoThread();
  const question = video?.cut?.question ?? null;
  return video === null || question === null ? null : (
    <OpenQuestion key={question.id} video={video} question={question} />
  );
}

function OpenQuestion(props: { readonly video: VideoThread; readonly question: QuestionView }) {
  const { video, question } = props;
  const gt = useGT();
  const actions = useVideoActions(video);
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [responding, setResponding] = useState(false);
  const requestId = RuntimeRequestId.make(question.id);
  const chosen = answers[question.id]?.selectedOptionValues?.[0];
  const request: PendingUserInput = {
    requestId,
    createdAt: question.at,
    responseCapability: "message",
    responseMode: "message",
    dismissible: false,
    questions: [
      {
        id: question.id,
        header: gt`Needs you · ${{ subject: question.header }}`,
        question: question.text,
        multiSelect: false,
        options: question.options.map((option) => ({
          label: option.label,
          value: option.id,
          description: [
            option.detail,
            option.length === null
              ? gt`No longer fits the cut`
              : gt`Film runs ${{ length: formatLength(option.length) }}`,
          ]
            .filter(Boolean)
            .join(" · "),
        })),
      },
    ],
  };
  const answer = async () => {
    const option = question.options.find(({ id }) => id === chosen);
    if (option === undefined || responding) return;
    setResponding(true);
    const answered = await actions.answerQuestion(question.id, { optionId: option.id });
    if (answered === null) {
      setResponding(false);
      setAnswers({});
      return;
    }
    video.sendMessage(gt`${{ question: question.header }}: ${{ answer: option.label }}`);
  };
  const media = video.project.media.find(({ id }) => id === question.footage?.mediaId);
  return (
    <>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[request]}
        cwd={video.directory}
        threadRef={video.threadRef}
        respondingRequestIds={responding ? [requestId] : []}
        answers={answers}
        questionIndex={0}
        onToggleOption={(_, value) => {
          const option = question.options.find(({ id }) => id === value);
          if (option === undefined || option.length === null || responding) return false;
          setAnswers({ [question.id]: { selectedOptionValues: [value] } });
          return true;
        }}
        onAdvance={() => void answer()}
        onDismiss={() => undefined}
      />
      {question.footage === undefined || media === undefined ? null : (
        <div className="px-4 pb-6">
          <WatchFileButton
            folder={video}
            file={media.file}
            title={media.name}
            range={question.footage}
            label={gt`Watch the ${{ length: formatDuration(question.footage.out - question.footage.in) }} it is about`}
          />
        </div>
      )}
    </>
  );
}
