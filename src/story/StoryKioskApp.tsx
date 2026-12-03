"use client";

import { defaultHeroAgeId, getHeroAge, heroAgeOptions, heroStoryLabel, heroTypes, type HeroType } from "./heroOptions";
import {
  ArrowLeftIcon,
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowRightIcon,
  CheckIcon,
  HomeIcon,
  MusicalNoteIcon,
  PrinterIcon,
  SparklesIcon,
  FilmIcon
} from "@heroicons/react/24/solid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildStoryPdfMetadata } from "./pdfMetadata";
import {
  cancelRestart,
  checkRestartStatus,
  clearAdminSession,
  clearRetiredClassSessions,
  requestRestart,
  readAdminSession,
  requestAdminLogin,
  requestStudentLogin,
  sessionLabel,
  type AdminSession,
  requestAdminLogout,
  verifyAdminSession,
  writeAdminSession,
  isNicknameSchool
} from "./adminSession";
import { getKioskArtworkSource } from "./storyArtwork";
import { characters, eventGroups, isNonsanSchool, nonsanPlaces, places, traits } from "./storyData";
import { isGeneratedSceneImage } from "./imageGeneration";
import { checkProxyHealth, generateSceneImage, generateStory, localStory } from "./storyEngine";
import { buildStoryVideo } from "./storyVideo";
import { clearWork, loadWork, pruneOldWorks, saveWork } from "./workStore";
import { containsBlockedWord } from "./contentFilter";
import { artStyles, defaultArtStyle, type ArtStyleId } from "./artStyles";
import { detectDevice, deviceNames, folderSteps, padletUploadSteps, padletUrl } from "./downloadHelp";
import {
  defaultMusicGenreId,
  getMusicGenre,
  musicGenres,
  nextMusicState,
  type StoryMusicGenre,
  type StoryMusicGenreId,
  type StoryMusicState
} from "./storyMusic";
import type { CharacterChoice, Choice, PlaceChoice, StoryResult, StorySelection } from "./storyTypes";

type Step = "login" | "attract" | "character" | "trait" | "place" | "events" | "loading" | "result";
type ImageGenerationMode = "cover" | "print" | null;
// 학생별로 이 기기에 보관하는 "만들던 동화" (workStore.ts). 같은 정보로 다시 들어오면 이어서 만든다.
type StoryWork = {
  character: CharacterChoice;
  heroName: string;
  gender: HeroType;
  heroAgeId: string;
  hairColorId: string;
  featureIds: string[];
  featureTab: "pick" | "write";
  featureText: string;
  creatureMode?: boolean;
  creatureText?: string;
  trait: Choice;
  place: PlaceChoice;
  events: StorySelection["events"];
  customTrait: string;
  customEvents: Record<keyof StorySelection["events"], string>;
  artStyle?: ArtStyleId;
  story: StoryResult;
  sceneImages: Record<number, string>;
};

type RestartPhase = "idle" | "confirm" | "pending" | "denied" | "error";

// 예전 버전이 localStorage에 그림까지 넣던 저장 키. 앱을 열 때 지운다.
const legacySavedStoriesKey = "geumsan-ai-story.savedStories.v1";

const schoolOptions = {
  초등학교: [
    "금산초등학교",
    "금산중앙초등학교",
    "금산동초등학교",
    "군북초등학교",
    "금성초등학교",
    "용문초등학교",
    "진산초등학교",
    "추부초등학교",
    "드림초등학교",
    "논산연무중앙초등학교",
    "보산원초등학교"
  ],
  중학교: ["제원중학교", "추부중학교", "부리중학교"]
};
const allSchoolOptions = [...schoolOptions.초등학교, ...schoolOptions.중학교];
const directSchoolValue = "__direct";

// 동화 영상(미리보기·다운로드)은 지금 수업에서 쓰지 않아 숨겨 둔다. 다시 쓰려면 true로 바꾼다.
const showVideoTools = false;

function fileOwnerOf(session: Pick<AdminSession, "role" | "student"> | null) {
  if (session?.role !== "student" || !session.student) return "";
  const { school, grade, classNo, number, name } = session.student;
  const shortSchool = school.replace(/\s+/g, "").replace(/초등학교$/, "초").replace(/중학교$/, "중");
  if (isNicknameSchool(school)) return `${shortSchool}_${name}`;
  return `${shortSchool}_${grade}-${classNo ?? 0}-${number}_${name}`;
}

// 패들렛 바로가기 단추 (주소가 아직 없으면 눌러도 안내만 한다)
function PadletButton({ className = "" }: { className?: string }) {
  if (!padletUrl) {
    return (
      <span className={`inline-flex min-h-12 items-center justify-center rounded-2xl border-2 border-dashed border-[#73DFFF]/40 px-4 text-sm font-black text-[#D4F5FF]/70 ${className}`}>
        패들렛 바로가기 (주소 준비 중)
      </span>
    );
  }
  return (
    <a
      href={padletUrl}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl border-2 border-[#FFB15D] bg-[#7B3FE4] px-5 text-base font-black text-white shadow-[0_0_20px_rgba(123,63,228,0.35)] active:scale-[0.98] ${className}`}
    >
      📌 패들렛 바로가기
    </a>
  );
}

function workOwnerOf(session: Pick<AdminSession, "role" | "student"> | null) {
  if (!session) return "";
  if (session.role === "student" && session.student) {
    const { school, grade, classNo, number, name } = session.student;
    // 서버(usageKey)와 같은 규칙: 띄어쓰기와 "초등학교/초", "중학교/중" 차이는 같은 학생으로 본다.
    const schoolKey = school.replace(/\s+/g, "").replace(/초등학교$/, "초").replace(/중학교$/, "중");
    return `student:${schoolKey}|${grade}|${classNo ?? ""}|${number}|${name.replace(/\s+/g, "")}`;
  }
  return "admin";
}

const stepOrder: Step[] = ["character", "trait", "place", "events"];
const stepLabels = ["주인공", "성격", "배경", "사건"];

const defaultCharacter = characters[0];
const defaultTrait = traits[0];
const defaultPlace = places[0];

// 주인공 외형 옵션 (label=화면 표시 한글, desc=이미지 프롬프트용 영어, swatch=머리색 미리보기)
const hairColors: { id: string; label: string; desc: string; swatch: string }[] = [
  { id: "black", label: "검정", desc: "black hair", swatch: "#222530" },
  { id: "brown", label: "갈색", desc: "brown hair", swatch: "#7B4A26" },
  { id: "blonde", label: "금발", desc: "golden blonde hair", swatch: "#E8C261" },
  { id: "red", label: "빨강", desc: "ginger red hair", swatch: "#C5502E" },
  { id: "pink", label: "분홍", desc: "pastel pink hair", swatch: "#F19ABF" },
  { id: "blue", label: "파랑", desc: "soft blue hair", swatch: "#5AA9E6" }
];
const heroFeatures: { id: string; label: string; desc: string }[] = [
  { id: "glasses", label: "안경", desc: "round glasses" },
  { id: "freckles", label: "주근깨", desc: "cute freckles" },
  { id: "curly", label: "곱슬머리", desc: "curly hair" },
  { id: "cap", label: "모자", desc: "a cap" },
  { id: "dimples", label: "보조개", desc: "dimples" },
  { id: "backpack", label: "가방", desc: "a small backpack" }
];
const defaultHairColor = hairColors[0];

function sanitizeCustomChoice(value: string) {
  return value
    .replace(/[^\u3131-\u318e\uac00-\ud7a3a-zA-Z0-9 .,!?~\-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
}

// 입력 중 값: 앞뒤 공백을 지우지 않는다(지우면 띄어쓰기를 칠 수 없다). 고를 때 sanitizeCustomChoice로 다듬는다.
function sanitizeTypingChoice(value: string) {
  return value
    .replace(/[^\u3131-\u318e\uac00-\ud7a3a-zA-Z0-9 .,!?~\-]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^\s+/, "")
    .slice(0, 24);
}

const maxFeatureTextLength = 40;

// 특징 직접 쓰기: 입력 중에는 앞뒤 공백을 남겨 둬야 띄어쓰기를 칠 수 있다. 사용할 때 trim 한다.
function sanitizeFeatureText(value: string) {
  return value
    .replace(/[^\u3131-\u318e\uac00-\ud7a3a-zA-Z0-9 .,!?~\-]/g, "")
    .replace(/\s+/g, " ")
    .slice(0, maxFeatureTextLength);
}

function isBlockedCustomChoice(value: string) {
  return containsBlockedWord(value);
}

function mascotGuideForStep(step: Step, characterName: string) {
  switch (step) {
    case "character":
      return "안녕! 나는 금산 인삼 요정 금삼이야. 1단계: 주인공을 골라주세요.";
    case "trait":
      return `2단계: ${characterName}의 성격을 선택해주세요.`;
    case "place":
      return "3단계: 이야기 배경을 골라주세요.";
    case "events":
      return "4단계: 기승전결 사건을 차례대로 선택해주세요.";
    case "loading":
      return "금삼이가 멋진 동화를 만들고 있어요. 잠시만 기다려주세요.";
    case "result":
      return "";
    default:
      return "";
  }
}

function buildSelection(
  character: CharacterChoice,
  trait: Choice,
  place: PlaceChoice,
  events: StorySelection["events"],
  heroName = "",
  gender: HeroType = "girl",
  hair = "",
  features: string[] = [],
  ageId?: string
): StorySelection {
  const name = heroName.trim() || "주인공";
  const age = getHeroAge(gender, ageId);
  return {
    character: {
      id: character.id,
      name,
      emoji: character.emoji,
      gender,
      age: age.id,
      heroLabel: heroStoryLabel(gender, age.id),
      ageDesc: age.desc,
      hair,
      features
    },
    trait,
    place: { id: place.id, name: place.name, sceneKey: place.sceneKey },
    events
  };
}

function choiceButtonClass(active: boolean) {
  return [
    "group min-h-0 rounded-3xl border-2 p-3 text-left shadow-[0_0_22px_rgba(36,77,255,0.16)] transition duration-200 ease-out sm:p-4",
    "active:scale-[0.98] focus:outline-none focus:ring-4 focus:ring-[#F2B33D]/40",
    active
      ? "border-[#FFB15D] bg-[#2E2442] text-white shadow-[0_0_28px_rgba(255,177,93,0.28)]"
      : "border-[#73DFFF]/25 bg-[#151F41] text-[#E8FCFF] hover:-translate-y-1 hover:border-[#FFB15D]"
  ].join(" ");
}

function compactChoiceButtonClass(active: boolean) {
  return [
    "group min-h-0 rounded-2xl border-2 p-2 text-left shadow-[0_0_18px_rgba(36,77,255,0.13)] transition duration-200 ease-out",
    "active:scale-[0.98] focus:outline-none focus:ring-4 focus:ring-[#F2B33D]/40",
    active
      ? "border-[#FFB15D] bg-[#2E2442] text-white shadow-[0_0_24px_rgba(255,177,93,0.24)]"
      : "border-[#73DFFF]/25 bg-[#151F41] text-[#E8FCFF] hover:-translate-y-0.5 hover:border-[#FFB15D]"
  ].join(" ");
}

function Progress({ activeStep }: { activeStep: Step }) {
  const index = Math.max(0, stepOrder.indexOf(activeStep));

  return (
    <div className="flex items-center gap-3" aria-label="진행 단계">
      {stepLabels.map((label, itemIndex) => {
        const active = itemIndex <= index;
        return (
          <div key={label} className="flex items-center gap-2">
            <span
              className={[
                "grid h-9 w-9 place-items-center rounded-full border-2 text-sm font-black",
                active ? "border-[#FFB15D] bg-[#F0633C] text-white" : "border-[#73DFFF]/30 bg-[#101A38]/80 text-[#D4F5FF]"
              ].join(" ")}
            >
              {itemIndex + 1}
            </span>
            <span className="hidden text-sm font-bold text-[#D4F5FF] md:inline">{label}</span>
          </div>
        );
      })}
    </div>
  );
}

function StatusPill({
  health
}: {
  health: { ok: boolean; provider: string; model: string; keyLoaded: boolean } | null;
}) {
  const connected = Boolean(health?.ok && health.keyLoaded);

  return (
    <div className="rounded-full border border-[#7DE8FF]/30 bg-[#101A38]/80 px-4 py-2 text-sm font-black text-white shadow-[0_0_22px_rgba(125,232,255,0.18)]">
      <span className={connected ? "text-[#7DFFD4]" : "text-[#FFD073]"}>{connected ? "AI 연결됨" : "내장 엔진 준비"}</span>
      {health?.provider ? <span className="ml-2 text-[#D4F5FF]">{health.provider}</span> : null}
    </div>
  );
}

function PrimaryButton({
  children,
  onClick,
  disabled = false
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-14 items-center justify-center gap-2 rounded-2xl border-2 border-[#FFB15D] bg-[#F0633C] px-6 text-base font-black text-white shadow-[0_0_26px_rgba(240,99,60,0.32)] transition hover:-translate-y-1 hover:bg-[#D94E2B] active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-[#6B5C72] disabled:shadow-none"
    >
      {children}
    </button>
  );
}

function SecondaryButton({
  children,
  onClick,
  disabled = false
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex min-h-12 items-center justify-center gap-2 rounded-2xl border-2 border-[#73DFFF]/55 bg-[#101A38]/72 px-5 text-sm font-black text-[#DDFBFF] transition hover:-translate-y-0.5 hover:border-[#FFB15D] active:scale-[0.98] disabled:cursor-not-allowed disabled:border-[#73DFFF]/20 disabled:text-[#D4F5FF]/45 disabled:hover:translate-y-0"
    >
      {children}
    </button>
  );
}

function HeaderActionButton({
  children,
  onClick
}: {
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-2xl border border-[#FFB15D]/65 bg-[#F0633C] px-3 text-sm font-black text-white shadow-[0_0_18px_rgba(240,99,60,0.22)] transition active:scale-[0.98]"
    >
      {children}
    </button>
  );
}

function KioskArtwork({
  imageSrc,
  generatedImage,
  guideText
}: {
  imageSrc: string;
  generatedImage?: string;
  guideText: string;
}) {
  return (
    <div className="pointer-events-none absolute inset-6 z-0 overflow-hidden rounded-[24px] border border-[#73DFFF]/20 bg-[#0B1230] shadow-[inset_0_0_60px_rgba(0,0,0,0.45)]">
      {generatedImage ? (
        <div
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ backgroundImage: `url(${generatedImage})`, backgroundPosition: "center", backgroundSize: "cover" }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="absolute inset-0 h-full w-full"
          style={{ backgroundImage: `url(${imageSrc})`, backgroundPosition: "center", backgroundSize: "cover" }}
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-[#090D20]/50 via-transparent to-[#090D20]/5" />
      {guideText ? (
        <div className="absolute bottom-6 left-5 flex max-w-[calc(100%-40px)] items-end gap-2">
          <GeumsamiNarrator className="h-[clamp(150px,24vh,240px)] w-auto shrink-0 object-contain drop-shadow-[0_18px_24px_rgba(0,0,0,0.35)]" />
          <div className="relative mb-[clamp(60px,10vh,110px)] max-w-[460px] break-keep rounded-2xl border-2 border-[#FFB15D]/75 bg-white px-5 py-4 text-left text-[clamp(18px,1.55vw,24px)] font-black leading-snug text-[#24304B] shadow-[0_14px_28px_rgba(0,0,0,0.24)]">
            <span className="absolute -left-3 bottom-5 h-5 w-5 rotate-45 border-b-2 border-l-2 border-[#FFB15D]/75 bg-white" />
            {guideText}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// 동화의 메인 캐릭터이자 설명하는 나레이터 '금삼이'.
// 배경이 투명한 WebM 영상으로 움직인다. iPhone·iPad(Safari)는 투명 영상을 못 그려서 정지 그림을 쓴다.
function GeumsamiNarrator({ className = "" }: { className?: string }) {
  const [useStill, setUseStill] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // React는 muted 속성을 처음에 확실히 넣어 주지 않아 자동 재생이 막힐 때가 있다. 직접 켜고 재생한다.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    const tryPlay = () => {
      if (video.paused) void video.play().catch(() => undefined);
    };
    tryPlay();
    // 브라우저가 자동 재생을 한 번 막아도, 준비되었을 때나 화면을 처음 누를 때 다시 재생한다.
    video.addEventListener("canplay", tryPlay);
    window.addEventListener("pointerdown", tryPlay, { once: true });
    document.addEventListener("visibilitychange", tryPlay);
    return () => {
      video.removeEventListener("canplay", tryPlay);
      window.removeEventListener("pointerdown", tryPlay);
      document.removeEventListener("visibilitychange", tryPlay);
    };
  }, [useStill]);

  useEffect(() => {
    const ua = navigator.userAgent;
    const appleTouch = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const safari = /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i.test(ua);
    setUseStill(appleTouch || safari);
  }, []);

  if (useStill) {
    return <img src="/images/geumsami.png" alt="" aria-hidden="true" className={className} draggable={false} />;
  }
  return (
    <video
      ref={videoRef}
      className={className}
      src="/videos/geumsami.webm"
      poster="/images/geumsami.png"
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden="true"
    />
  );
}

// PDF 표지 아래 "작가 : 학교명, 이름". 관리자로 만든 동화는 "작가 : 관리자".
function coverAuthorLine(session: Pick<AdminSession, "role" | "student"> | null) {
  if (session?.role === "student" && session.student) {
    return `작가 : ${session.student.school}, ${session.student.name}`;
  }
  return "작가 : 관리자";
}

function MiniPlaceArt({ place }: { place: PlaceChoice }) {
  const scene = place.sceneKey;

  if (place.imageSrc) {
    return (
      <span className="relative mb-1.5 block h-12 overflow-hidden rounded-xl border border-[#73DFFF]/30 bg-[#111A39] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_10px_22px_rgba(0,0,0,0.22)]">
        <img
          src={place.imageSrc}
          alt=""
          aria-hidden="true"
          className="h-full w-full scale-110 object-cover"
          draggable={false}
        />
        <span className="absolute inset-0 bg-[radial-gradient(circle_at_72%_18%,rgba(255,245,169,0.32),transparent_30%),linear-gradient(180deg,rgba(255,255,255,0.12),rgba(8,14,35,0.12))]" />
      </span>
    );
  }

  return (
    <span className="relative mb-1.5 block h-12 overflow-hidden rounded-xl border border-[#73DFFF]/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_10px_22px_rgba(0,0,0,0.22)]">
      <span
        className="absolute inset-0"
        style={{
          background:
            scene === "sea"
              ? "radial-gradient(circle at 80% 18%,#FFF2A2,transparent 16%),linear-gradient(180deg,#69E7FF 0%,#229BE4 48%,#074178 100%)"
              : scene === "cloud"
                ? "radial-gradient(circle at 75% 18%,#FFF1B8,transparent 18%),linear-gradient(180deg,#AFC4FF 0%,#F2FBFF 52%,#8C9EF1 100%)"
                : `radial-gradient(circle at 78% 16%, #FFF0A8, transparent 18%), radial-gradient(circle at 18% 18%, rgba(255,255,255,0.58), transparent 18%), linear-gradient(135deg, ${place.color}, #244066 66%, #111A39)`
        }}
      />
      {scene === "village" ? (
        <>
          <span className="absolute inset-x-0 bottom-0 h-7 rounded-t-[55%] bg-[linear-gradient(180deg,#99D982,#4FAE67)]" />
          <span className="absolute bottom-4 left-5 h-8 w-10 rounded-t-2xl rounded-b-md bg-[linear-gradient(145deg,#FFE1A5,#E99C58)] shadow-[inset_-4px_-5px_8px_rgba(122,60,34,0.18),0_6px_10px_rgba(0,0,0,0.18)]" />
          <span className="absolute bottom-11 left-3 h-0 w-0 border-x-[26px] border-b-[24px] border-x-transparent border-b-[#E56F47] drop-shadow-[0_4px_3px_rgba(0,0,0,0.2)]" />
          <span className="absolute bottom-4 left-20 h-9 w-9 rounded-t-2xl rounded-b-md bg-[linear-gradient(145deg,#FFF0B7,#F4B96A)] shadow-[inset_-4px_-5px_8px_rgba(122,60,34,0.18),0_6px_10px_rgba(0,0,0,0.18)]" />
          <span className="absolute bottom-[52px] left-[70px] h-0 w-0 border-x-[26px] border-b-[27px] border-x-transparent border-b-[#F07D4D] drop-shadow-[0_4px_3px_rgba(0,0,0,0.2)]" />
          <span className="absolute bottom-5 right-7 h-5 w-9 rounded-full bg-[#FFE07A]/85 blur-[1px]" />
        </>
      ) : null}
      {scene === "forest" ? (
        <>
          <span className="absolute inset-x-0 bottom-0 h-6 rounded-t-[60%] bg-[linear-gradient(180deg,#67C978,#2D7545)]" />
          {[18, 48, 82, 118].map((left) => (
            <span key={left} className="absolute bottom-4 h-12 w-9 rounded-t-full bg-[linear-gradient(145deg,#82E6A2,#2FAE66)] shadow-[inset_-5px_-7px_9px_rgba(9,80,45,0.22),0_7px_10px_rgba(0,0,0,0.18)]" style={{ left }} />
          ))}
          <span className="absolute bottom-3 right-8 h-10 w-11 rounded-t-full bg-[linear-gradient(145deg,#FFB19E,#F16F5D)] shadow-[inset_-5px_-6px_8px_rgba(129,40,38,0.2)]" />
        </>
      ) : null}
      {scene === "island" ? (
        <>
          <span className="absolute inset-x-0 bottom-0 h-7 bg-[linear-gradient(180deg,#2BAFE4,#1267A9)]" />
          <span className="absolute bottom-5 left-8 h-7 w-24 rounded-[50%] bg-[linear-gradient(145deg,#FFE98C,#F6BB4B)] shadow-[0_7px_12px_rgba(0,0,0,0.2)]" />
          <span className="absolute bottom-10 left-16 h-11 w-3 rounded-full bg-[linear-gradient(90deg,#A96A37,#71411F)]" />
          <span className="absolute bottom-[68px] left-14 h-8 w-16 -rotate-12 rounded-[50%] bg-[linear-gradient(145deg,#74DE8E,#35A95A)] shadow-[inset_-5px_-5px_8px_rgba(22,92,45,0.22)]" />
          <span className="absolute bottom-[60px] left-8 h-7 w-14 rotate-12 rounded-[50%] bg-[linear-gradient(145deg,#8AF0A5,#40BA66)]" />
        </>
      ) : null}
      {scene === "sea" ? (
        <>
          <span className="absolute left-0 top-6 h-3 w-full bg-[linear-gradient(90deg,transparent,#B9F7FF,transparent,#B9F7FF,transparent)] opacity-70" />
          <span className="absolute bottom-3 left-8 h-7 w-12 rounded-[50%] bg-[linear-gradient(145deg,#FFC06C,#F6903D)] shadow-[inset_-5px_-5px_8px_rgba(127,62,22,0.2),0_6px_10px_rgba(0,0,0,0.18)]" />
          <span className="absolute bottom-4 left-[70px] h-0 w-0 border-y-[8px] border-r-[14px] border-y-transparent border-r-[#FFB15D]" />
          <span className="absolute bottom-2 right-8 h-11 w-5 rounded-t-full bg-[linear-gradient(145deg,#8DFFE0,#35C89F)]" />
          <span className="absolute bottom-2 right-14 h-8 w-4 rounded-t-full bg-[linear-gradient(145deg,#B7FFD0,#6DD98A)]" />
        </>
      ) : null}
      {scene === "cloud" ? (
        <>
          <span className="absolute bottom-3 left-4 h-8 w-20 rounded-full bg-[linear-gradient(145deg,#FFFFFF,#DDEBFF)] shadow-[inset_-5px_-6px_9px_rgba(102,128,180,0.2)]" />
          <span className="absolute bottom-6 left-12 h-9 w-14 rounded-full bg-[linear-gradient(145deg,#FFFFFF,#E3EEFF)]" />
          <span className="absolute bottom-10 right-10 h-10 w-9 rounded-t-lg bg-[linear-gradient(145deg,#FFE89C,#F0B854)] shadow-[inset_-4px_-5px_8px_rgba(128,82,22,0.18)]" />
          <span className="absolute bottom-20 right-8 h-0 w-0 border-x-[22px] border-b-[22px] border-x-transparent border-b-[#F0A34D]" />
          <span className="absolute bottom-5 right-4 h-7 w-16 rounded-full bg-white/90" />
        </>
      ) : null}
      {scene === "insam" ? (
        <>
          {/* 인삼밭: 흙 이랑 + 검은 그늘막 + 초록 잎 + 붉은 열매, 뒤편에 초가집 */}
          <span className="absolute inset-x-0 bottom-0 h-6 bg-[linear-gradient(180deg,#9A6B3F,#6B4526)]" />
          {[6, 46, 86, 126].map((left) => (
            <span key={left} className="absolute bottom-6 h-3 w-9 rounded-t-full bg-[linear-gradient(145deg,#7FD27A,#3E8E45)]" style={{ left }} />
          ))}
          {[14, 54, 94, 134].map((left) => (
            <span key={left} className="absolute bottom-8 h-2 w-2 rounded-full bg-[#E53935] shadow-[0_0_4px_rgba(229,57,53,0.7)]" style={{ left }} />
          ))}
          <span className="absolute bottom-[38px] left-0 h-2 w-full -skew-y-3 bg-[#1F2A24]/85 shadow-[0_4px_6px_rgba(0,0,0,0.25)]" />
          <span className="absolute bottom-[46px] right-6 h-5 w-10 rounded-b-sm bg-[linear-gradient(145deg,#F2DDB0,#C99B5E)]" />
          <span className="absolute bottom-[64px] right-3 h-3 w-16 rounded-t-[60%] bg-[linear-gradient(180deg,#E3C27A,#B88A3E)]" />
        </>
      ) : null}
      {scene === "jeokbyeok" ? (
        <>
          {/* 적벽강: 붉은 절벽 + 푸른 강물 띠 */}
          <span className="absolute bottom-6 left-0 h-14 w-24 rounded-tr-[40%] bg-[linear-gradient(160deg,#D9784A,#8E3B22)] shadow-[inset_-6px_-6px_10px_rgba(60,20,10,0.3)]" />
          <span className="absolute bottom-6 left-16 h-9 w-16 rounded-tr-[60%] bg-[linear-gradient(160deg,#C9663C,#7D3219)]" />
          <span className="absolute bottom-[52px] left-3 h-4 w-10 rounded-full bg-[linear-gradient(145deg,#6FC27A,#3A8A4A)]" />
          <span className="absolute inset-x-0 bottom-0 h-7 bg-[linear-gradient(180deg,#58C3E8,#1D6FA8)]" />
          <span className="absolute bottom-3 left-6 h-1 w-20 rounded-full bg-white/60" />
          <span className="absolute bottom-1.5 right-8 h-1 w-14 rounded-full bg-white/50" />
        </>
      ) : null}
      {scene === "chilbaek" ? (
        <>
          {/* 칠백의총: 회색 비석 + 소나무, 차분한 색 */}
          <span className="absolute inset-x-0 bottom-0 h-6 rounded-t-[45%] bg-[linear-gradient(180deg,#86A98A,#4D6B53)]" />
          <span className="absolute bottom-5 left-[60px] h-12 w-7 rounded-t-md bg-[linear-gradient(145deg,#D9DDE3,#8A929C)] shadow-[inset_-4px_-5px_7px_rgba(40,48,58,0.25),0_6px_10px_rgba(0,0,0,0.2)]" />
          <span className="absolute bottom-4 left-[52px] h-2 w-11 rounded-sm bg-[#7C848E]" />
          {[14, 116].map((left) => (
            <span key={left} className="absolute bottom-5 h-0 w-0 border-x-[14px] border-b-[34px] border-x-transparent border-b-[#2F6B45] drop-shadow-[0_4px_3px_rgba(0,0,0,0.2)]" style={{ left }} />
          ))}
          {[24, 126].map((left) => (
            <span key={left} className="absolute bottom-2 h-4 w-2 bg-[#6B4A2F]" style={{ left }} />
          ))}
        </>
      ) : null}
      {scene === "tapjeong" ? (
        <>
          {/* 탑정호 출렁다리: 넓은 호수 + 호수를 가로지르는 다리와 주탑 */}
          <span className="absolute inset-x-0 bottom-0 h-8 bg-[linear-gradient(180deg,#6CC7EC,#2177B5)]" />
          <span className="absolute bottom-7 left-0 h-5 w-14 rounded-tr-[70%] bg-[linear-gradient(160deg,#6FB86F,#3C7F45)]" />
          <span className="absolute bottom-7 right-0 h-6 w-16 rounded-tl-[70%] bg-[linear-gradient(160deg,#6FB86F,#3C7F45)]" />
          <span className="absolute bottom-9 left-4 right-4 h-1 rounded-full bg-[#F4F1E8] shadow-[0_2px_3px_rgba(0,0,0,0.3)]" />
          {[48, 104].map((left) => (
            <span key={left} className="absolute bottom-9 h-8 w-1.5 rounded-t bg-[#E8E2D2]" style={{ left }} />
          ))}
          <span className="absolute bottom-[52px] left-[50px] h-[2px] w-14 rotate-[8deg] bg-[#E8E2D2]/80" />
          <span className="absolute bottom-3 left-8 h-1 w-16 rounded-full bg-white/55" />
        </>
      ) : null}
      {scene === "strawberry" ? (
        <>
          {/* 논산 딸기밭: 비닐하우스 + 초록 이랑 + 빨간 딸기 */}
          <span className="absolute bottom-6 right-3 h-10 w-20 rounded-t-full border-2 border-white/70 bg-white/35" />
          <span className="absolute inset-x-0 bottom-0 h-7 bg-[linear-gradient(180deg,#8E6440,#5E3F24)]" />
          {[4, 40, 76, 112].map((left) => (
            <span key={left} className="absolute bottom-5 h-3 w-9 rounded-t-full bg-[linear-gradient(145deg,#7FD27A,#3E8E45)]" style={{ left }} />
          ))}
          {[10, 22, 46, 58, 82, 94, 118, 130].map((left, i) => (
            <span key={left} className={`absolute h-2.5 w-2 rounded-b-full bg-[#E5323F] shadow-[0_0_3px_rgba(229,50,63,0.7)] ${i % 2 ? "bottom-3" : "bottom-4"}`} style={{ left }} />
          ))}
        </>
      ) : null}
      {scene === "sunshine" ? (
        <>
          {/* 선샤인랜드: 옛 거리 촬영장 — 낮은 건물과 간판 */}
          <span className="absolute inset-x-0 bottom-0 h-5 bg-[linear-gradient(180deg,#B9A27E,#8A7351)]" />
          <span className="absolute bottom-5 left-2 h-12 w-12 bg-[linear-gradient(145deg,#C8A67A,#8F6B43)]" />
          <span className="absolute bottom-[60px] left-1 h-2 w-14 bg-[#5B4532]" />
          <span className="absolute bottom-12 left-4 h-2.5 w-8 rounded-sm bg-[#E9D9A8]" />
          <span className="absolute bottom-5 left-16 h-9 w-14 bg-[linear-gradient(145deg,#D7C3A0,#9E845E)]" />
          <span className="absolute bottom-[56px] left-[60px] h-2 w-16 bg-[#6E4E36]" />
          <span className="absolute bottom-5 right-3 h-14 w-12 bg-[linear-gradient(145deg,#B48E62,#7E5E3A)]" />
          <span className="absolute bottom-[72px] right-2 h-2 w-14 bg-[#4F3B2A]" />
          <span className="absolute bottom-12 right-5 h-2.5 w-8 rounded-sm bg-[#F1C46A]" />
        </>
      ) : null}
      {scene === "gwanchok" ? (
        <>
          {/* 관촉사 은진미륵: 언덕 위 커다란 돌부처(모자 모양 머리 장식) + 소나무 */}
          <span className="absolute inset-x-0 bottom-0 h-7 rounded-t-[50%] bg-[linear-gradient(180deg,#8DB48A,#557B55)]" />
          <span className="absolute bottom-5 left-[62px] h-12 w-8 rounded-t-[40%] bg-[linear-gradient(145deg,#E3E1D8,#9C9988)] shadow-[inset_-4px_-5px_7px_rgba(40,40,30,0.25)]" />
          <span className="absolute bottom-[66px] left-[56px] h-1.5 w-11 rounded-sm bg-[#8E8B7B]" />
          <span className="absolute bottom-[70px] left-[60px] h-1.5 w-9 rounded-sm bg-[#A3A08F]" />
          {[16, 122].map((left) => (
            <span key={left} className="absolute bottom-5 h-0 w-0 border-x-[13px] border-b-[30px] border-x-transparent border-b-[#2F6B45]" style={{ left }} />
          ))}
        </>
      ) : null}
      <span className="absolute inset-0 rounded-xl bg-[radial-gradient(circle_at_25%_18%,rgba(255,255,255,0.42),transparent_18%),linear-gradient(180deg,rgba(255,255,255,0.2),transparent_42%,rgba(0,0,0,0.2))]" />
    </span>
  );
}

function fallbackSceneImage(images: Record<number, string>, pageIndex: number) {
  for (let index = pageIndex - 1; index >= 0; index -= 1) {
    if (images[index]) return images[index];
  }

  for (let index = pageIndex + 1; index < 6; index += 1) {
    if (images[index]) return images[index];
  }

  return undefined;
}

function StoryTextPanel({
  story,
  pageIndex,
  imageReady,
  onPrev,
  onNext
}: {
  story: StoryResult;
  pageIndex: number;
  imageReady: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <article
        key={`text-${pageIndex}`}
        className="animate-[pageIn_360ms_ease-out] flex flex-col rounded-[24px] border-2 border-[#FFB15D]/45 bg-[#FFFDF7] p-[0.8rem] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.7),0_0_20px_rgba(255,177,93,0.16)]"
      >
        <p className="mb-2 text-sm font-black text-[#A16B32]">{pageIndex + 1} / {story.pages.length}쪽</p>
        <p className="text-[clamp(18px,2.25vw,22px)] font-bold leading-[1.58] text-[#312D29]">{story.pages[pageIndex]}</p>
      </article>
      <div className="grid grid-cols-2 gap-3">
        <SecondaryButton onClick={onPrev}>
          <ArrowLeftIcon className="h-5 w-5" /> 이전 쪽
        </SecondaryButton>
        <SecondaryButton onClick={onNext}>
          다음 쪽 <ArrowRightIcon className="h-5 w-5" />
        </SecondaryButton>
      </div>
      {!imageReady ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#73DFFF]/25 bg-[#101A38]/72 py-3 text-sm font-black text-[#D4F5FF]">
          <SparklesIcon className="h-4 w-4 animate-pulse" /> 이미지 생성 중...
        </div>
      ) : null}
    </div>
  );
}


// PDF 저장 + 패들렛 바로가기 (결과 화면 맨 아래)
function SaveShareBar({
  story,
  pageIndex,
  onSavePdf,
  pdfBusy
}: {
  story: StoryResult;
  pageIndex: number;
  onSavePdf: () => void;
  pdfBusy: boolean;
}) {
  return (
    <div className="grid gap-1.5 rounded-2xl border border-[#FFB15D]/45 bg-[#2E2442]/70 p-2 text-center">
      <p className="text-sm font-black text-[#FFE9B0]">
        {pageIndex === story.pages.length - 1
          ? "마지막 쪽이에요! PDF를 저장한 뒤 패들렛에 올려 친구들과 나눠요."
          : "6쪽까지 읽고 PDF로 저장한 뒤 패들렛에 올려요."}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onSavePdf}
          disabled={pdfBusy}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 whitespace-nowrap rounded-2xl border-2 border-[#FFB15D] bg-[#F0633C] px-4 text-base font-black text-white shadow-[0_0_20px_rgba(240,99,60,0.3)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <ArrowDownTrayIcon className="h-5 w-5" /> {pdfBusy ? "PDF 준비 중…" : "PDF 저장"}
        </button>
        <PadletButton className="w-full" />
      </div>
    </div>
  );
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCoverImage(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number, r: number) {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let dw = w;
  let dh = h;
  let dx = x;
  let dy = y;
  if (imgRatio > boxRatio) {
    dh = h;
    dw = h * imgRatio;
    dx = x - (dw - w) / 2;
  } else {
    dw = w;
    dh = w / imgRatio;
    dy = y - (dh - h) / 2;
  }
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const ch of text) {
    if (ch === "\n") {
      lines.push(line);
      line = "";
      continue;
    }
    const candidate = line + ch;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = ch;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

// 브라우저 인쇄(팝업/iframe)는 태블릿 Chrome에서 자주 "인쇄 중 문제가 발생했습니다"로 실패한다.
// 인쇄 파이프라인을 거치지 않고 canvas로 각 쪽을 직접 그려 jsPDF로 묶어 PDF 파일을 다운로드한다.
// canvas의 fillText는 한글을 시스템 폰트로 렌더하므로 별도 폰트 임베딩이 필요 없다.
async function generateStoryPdf({
  title,
  author,
  footer,
  pages,
  images,
  filename
}: {
  title: string;
  author: string;
  footer: string;
  pages: string[];
  images: Record<number, string>;
  filename: string;
}) {
  const { jsPDF } = await import("jspdf");
  if (document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // 폰트 로딩 대기 실패는 무시 (시스템 폰트로 대체 렌더됨)
    }
  }

  const W = 1754;
  const H = 1240; // 약 150dpi A4 가로
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const defaultBg = `${window.location.origin}/images/story-default-bg.png`;
  const pageImages = await Promise.all(
    pages.map((_, index) => loadImageElement(images[index] || fallbackSceneImage(images, index) || defaultBg))
  );

  const pdf = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const pw = pdf.internal.pageSize.getWidth();
  const ph = pdf.internal.pageSize.getHeight();
  let pageCount = 0;
  const commitPage = () => {
    const jpeg = canvas.toDataURL("image/jpeg", 0.9);
    if (pageCount > 0) pdf.addPage();
    pdf.addImage(jpeg, "JPEG", 0, 0, pw, ph);
    pageCount += 1;
  };

  // 표지: 위 = 수업 이름, 가운데 = 동화 제목(큰 글씨 한 줄), 아래 = 작가
  const cover = ctx.createLinearGradient(0, 0, W, H);
  cover.addColorStop(0, "#101a38");
  cover.addColorStop(1, "#1a244c");
  ctx.fillStyle = cover;
  ctx.fillRect(0, 0, W, H);

  // 안쪽 테두리 (책 표지 느낌)
  ctx.strokeStyle = "rgba(255, 208, 115, 0.55)";
  ctx.lineWidth = 4;
  roundRectPath(ctx, 60, 60, W - 120, H - 120, 36);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  // 위: 금산교육지원청 "찾아가는 AI동화 수업"
  ctx.fillStyle = "#dff9ff";
  ctx.font = "700 40px Pretendard, sans-serif";
  ctx.fillText("금산교육지원청", W / 2, 230);
  ctx.fillStyle = "#FFD073";
  ctx.font = "800 60px Pretendard, sans-serif";
  ctx.fillText("\u201C찾아가는 AI동화 수업\u201D", W / 2, 305);

  // 장식 구분선
  const drawDivider = (y: number) => {
    ctx.strokeStyle = "rgba(255, 208, 115, 0.7)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 260, y);
    ctx.lineTo(W / 2 - 24, y);
    ctx.moveTo(W / 2 + 24, y);
    ctx.lineTo(W / 2 + 260, y);
    ctx.stroke();
    ctx.fillStyle = "#FFD073";
    ctx.beginPath();
    ctx.moveTo(W / 2, y - 12);
    ctx.lineTo(W / 2 + 12, y);
    ctx.lineTo(W / 2, y + 12);
    ctx.lineTo(W / 2 - 12, y);
    ctx.closePath();
    ctx.fill();
  };
  drawDivider(400);

  // 가운데: 동화 제목 — 한 줄에 들어가도록 글자 크기를 줄여 맞춘다
  const titleMaxW = W - 300;
  let titleSize = 120;
  ctx.font = `900 ${titleSize}px Pretendard, sans-serif`;
  while (titleSize > 56 && ctx.measureText(title).width > titleMaxW) {
    titleSize -= 4;
    ctx.font = `900 ${titleSize}px Pretendard, sans-serif`;
  }
  ctx.fillStyle = "#ffffff";
  ctx.shadowColor = "rgba(125, 232, 255, 0.35)";
  ctx.shadowBlur = 24;
  if (ctx.measureText(title).width <= titleMaxW) {
    ctx.fillText(title, W / 2, 610);
  } else {
    // 아주 긴 제목만 두 줄
    const lines = wrapCanvasText(ctx, title, titleMaxW).slice(0, 2);
    lines.forEach((line, i) => ctx.fillText(line, W / 2, 610 + (i - (lines.length - 1) / 2) * titleSize * 1.2));
  }
  ctx.shadowBlur = 0;
  ctx.shadowColor = "transparent";

  drawDivider(820);

  // 아래: 작가 : 학교명, 이름
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 52px Pretendard, sans-serif";
  ctx.fillText(author, W / 2, 920);

  // 맨 아래 작은 식별 정보(배경 장소)
  ctx.fillStyle = "rgba(223, 249, 255, 0.6)";
  ctx.font = "600 28px Pretendard, sans-serif";
  ctx.fillText(footer, W / 2, H - 120);
  ctx.textBaseline = "top";
  commitPage();

  // 본문 6쪽
  for (let i = 0; i < pages.length; i += 1) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);

    const margin = 70;
    const gap = 50;
    const colW = (W - margin * 2 - gap) / 2;
    const colH = H - margin * 2;

    const img = pageImages[i];
    if (img) {
      drawCoverImage(ctx, img, margin, margin, colW, colH, 40);
    } else {
      ctx.fillStyle = "#eef4f7";
      roundRectPath(ctx, margin, margin, colW, colH, 40);
      ctx.fill();
    }

    const cardX = margin + colW + gap;
    ctx.fillStyle = "#fffdf7";
    roundRectPath(ctx, cardX, margin, colW, colH, 40);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#e7c884";
    roundRectPath(ctx, cardX, margin, colW, colH, 40);
    ctx.stroke();

    const pad = 70;
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#a16b32";
    ctx.font = "900 30px Pretendard, sans-serif";
    ctx.fillText(`${i + 1} / ${pages.length}쪽`, cardX + pad, margin + pad);

    ctx.fillStyle = "#312d29";
    ctx.font = "800 42px Pretendard, sans-serif";
    const textLines = wrapCanvasText(ctx, pages[i] || "", colW - pad * 2);
    const lineH = 68;
    const blockH = textLines.length * lineH;
    let bodyY = margin + colH / 2 - blockH / 2;
    for (const line of textLines) {
      ctx.fillText(line, cardX + pad, bodyY);
      bodyY += lineH;
    }
    commitPage();
  }

  return new File([pdf.output("blob")], filename, { type: "application/pdf" });
}

export function StoryKioskApp() {
  const [step, setStep] = useState<Step>("login");
  // 학년 선택은 없앴다. 모든 학생이 같은 흐름(풍부한 글 + 동화 영상 만들기)으로 진행한다.
  const grade = "all";
  // 첫 화면 입장 정보. 학교명·학년은 로그아웃해도 남겨 둬서 같은 반 다음 학생이 이어 쓰기 쉽게 한다.
  const [studentSchool, setStudentSchool] = useState("");
  const [studentGrade, setStudentGrade] = useState("");
  const [studentClass, setStudentClass] = useState("");
  // 학교 목록에 없는 학교를 직접 적는 중인지
  const [schoolDirect, setSchoolDirect] = useState(false);
  const [studentNumber, setStudentNumber] = useState("");
  const [studentName, setStudentName] = useState("");
  const [adminMode, setAdminMode] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [classId, setClassId] = useState("");
  const [classSessionToken, setClassSessionToken] = useState("");
  const [coverAuthor, setCoverAuthor] = useState("작가 : 관리자");
  const [isAdmin, setIsAdmin] = useState(false);
  const [classLoginMessage, setClassLoginMessage] = useState("");
  const [classLoginPending, setClassLoginPending] = useState(false);
  const [character, setCharacter] = useState<CharacterChoice>(defaultCharacter);
  const [heroName, setHeroName] = useState("");
  const [gender, setGender] = useState<HeroType>("girl");
  const [heroAgeId, setHeroAgeId] = useState(defaultHeroAgeId.girl);
  const [hairColorId, setHairColorId] = useState(defaultHairColor.id);
  const [featureIds, setFeatureIds] = useState<string[]>([]);
  const [featureTab, setFeatureTab] = useState<"pick" | "write">("pick");
  const [featureText, setFeatureText] = useState("");
  // 동물·사물 주인공(직접 쓰기). 켜면 유형·나이대 대신 쓴 것이 주인공이 된다.
  const [creatureMode, setCreatureMode] = useState(false);
  const [creatureText, setCreatureText] = useState("");
  const [trait, setTrait] = useState<Choice>(defaultTrait);
  const [place, setPlace] = useState<PlaceChoice>(defaultPlace);
  const [events, setEvents] = useState<StorySelection["events"]>({
    opening: eventGroups.opening[0],
    development: eventGroups.development[0],
    climax: eventGroups.climax[0],
    ending: eventGroups.ending[0]
  });
  const [story, setStory] = useState<StoryResult>(() => localStory(buildSelection(defaultCharacter, defaultTrait, defaultPlace, {
    opening: eventGroups.opening[0],
    development: eventGroups.development[0],
    climax: eventGroups.climax[0],
    ending: eventGroups.ending[0]
  })));
  const [pageIndex, setPageIndex] = useState(0);
  const [health, setHealth] = useState<Awaited<ReturnType<typeof checkProxyHealth>>>(null);
  const [sceneImages, setSceneImages] = useState<Record<number, string>>({});
  const [imageGenerationMode, setImageGenerationMode] = useState<ImageGenerationMode>(null);
  const [imageGenerationMessage, setImageGenerationMessage] = useState("");
  // 이 기기에 보관 중인 내 동화가 있는지(이어서 만들기), 누구의 동화인지
  const [workOwner, setWorkOwner] = useState("");
  const [hasWork, setHasWork] = useState(false);
  const [restartPhase, setRestartPhase] = useState<RestartPhase>("idle");
  // PDF 저장 뒤 안내 창 (파일 이름, 바로 보기용 주소)
  const [pdfDone, setPdfDone] = useState<{ file: File; url: string } | null>(null);
  const [showFolderSteps, setShowFolderSteps] = useState(false);
  const [fileOwner, setFileOwner] = useState("");
  // 로그인한 학생의 학교(논산 장소를 보여 줄지 정한다)
  const [sessionSchool, setSessionSchool] = useState("");
  // 사건 화면에서 "이미 만들었어요"로 막혀 요청하는 경우(이 기기에 남은 동화가 없을 때)
  const [restartFromLimit, setRestartFromLimit] = useState(false);
  const [customTrait, setCustomTrait] = useState("");
  const [customPlace, setCustomPlace] = useState("");
  // 그림 스타일: 그림을 한 장이라도 만들면 그 동화 안에서는 바꿀 수 없다(6쪽이 한 권처럼 보이게)
  const [artStyle, setArtStyle] = useState<ArtStyleId>(defaultArtStyle);
  const [customEvents, setCustomEvents] = useState<Record<keyof StorySelection["events"], string>>({
    opening: "",
    development: "",
    climax: "",
    ending: ""
  });
  const [customError, setCustomError] = useState("");
  const [musicState, setMusicState] = useState<StoryMusicState>("paused");
  const [musicGenreId, setMusicGenreId] = useState<StoryMusicGenreId>(defaultMusicGenreId);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // 첫 화면 타이틀 영상(16:9)이 화면에 맞춰 줄어든 크기. 로그인 상자도 같은 비율로 키우고 줄인다.
  const titleFrameRef = useRef<HTMLDivElement | null>(null);
  const [titleScale, setTitleScale] = useState(1);
  // 세로 화면(폭:높이 4:5 이하, 휴대폰·세로 태블릿)은 세로 전용 타이틀 영상과 작은 로그인 상자를 쓴다.
  const [titlePortrait, setTitlePortrait] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(max-aspect-ratio: 4/5)");
    const update = () => setTitlePortrait(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // 동화 영상 만들기 상태
  const [videoPhase, setVideoPhase] = useState<"idle" | "render" | "ready">("idle");
  const [videoMessage, setVideoMessage] = useState("");
  // 완성된 동화 영상(미리보기/다운로드 공용). 한 번 만들면 재생도, 다운로드도 이걸로 한다.
  const [storyVideoUrl, setStoryVideoUrl] = useState<string | null>(null);
  const [storyVideoName, setStoryVideoName] = useState("");
  // 6쪽 전부를 각각 그린다. 쪽마다 고유한 장면 텍스트로 생성하므로 같은 그림이 재사용되지 않는다.
  const IMAGE_PAGES = [0, 1, 2, 3, 4, 5] as const;

  const visiblePlaces = useMemo(
    () => (isAdmin || isNonsanSchool(sessionSchool) ? [...places, ...nonsanPlaces] : places),
    [isAdmin, sessionSchool]
  );
  const hairDesc = useMemo(() => hairColors.find((c) => c.id === hairColorId)?.desc || "", [hairColorId]);
  const featureTextTrimmed = featureText.trim();
  const featureTextBlocked = featureTextTrimmed ? isBlockedCustomChoice(featureTextTrimmed) : false;
  // 특징은 지금 고른 탭 하나만 쓴다: "골라서 선택"이면 고른 버튼만, "직접 쓰기"면 쓴 글만.
  const featureDescs = useMemo(
    () => (featureTab === "pick" ? heroFeatures.filter((f) => featureIds.includes(f.id)).map((f) => f.desc) : []),
    [featureTab, featureIds]
  );
  // 직접 쓴 모습(옷차림 포함)은 그림 서버가 기본 옷 대신 쓴다. 금지어가 들어간 글은 넣지 않는다.
  const lookText = featureTab === "write" && featureTextTrimmed && !featureTextBlocked ? featureTextTrimmed : "";
  const creatureTrimmed = creatureText.trim();
  const creatureBlocked = creatureTrimmed ? isBlockedCustomChoice(creatureTrimmed) : false;
  const creature = creatureMode && creatureTrimmed && !creatureBlocked ? creatureTrimmed : "";
  const selection = useMemo(() => {
    const base = buildSelection(character, trait, place, events, heroName, gender, hairDesc, featureDescs, heroAgeId);
    const withCreature = creature ? { creature, heroLabel: creature, ageDesc: "" } : {};
    return { ...base, character: { ...base.character, lookText, ...withCreature }, artStyle };
  }, [character, trait, place, events, heroName, gender, hairDesc, featureDescs, heroAgeId, lookText, creature, artStyle]);
  const pdfMetadata = useMemo(
    () =>
      buildStoryPdfMetadata({
        // PDF 파일 이름 접두사. 관리자 아이디를 파일명에 노출하지 않는다.
        classId: "geumsan",
        characterName: heroName.trim() || "주인공",
        place: place.name,
        gender,
        age: heroAgeId,
        createdAt: new Date(),
        ownerLabel: fileOwner,
        heroWord: creature
      }),
    [heroName, place.name, gender, heroAgeId, fileOwner, creature]
  );
  const currentStepIndex = stepOrder.indexOf(step);
  const currentSceneImage = step === "result" ? sceneImages[pageIndex] || fallbackSceneImage(sceneImages, pageIndex) : undefined;
  const kioskArtworkImageSrc = getKioskArtworkSource({ step, placeImageSrc: place.imageSrc, generatedImage: currentSceneImage });
  const mascotGuide = useMemo(() => mascotGuideForStep(step, character.name), [character.name, step]);
  const selectedMusicGenre = useMemo(() => getMusicGenre(musicGenreId), [musicGenreId]);
  const printableImagesReady = IMAGE_PAGES.every((index) => Boolean(sceneImages[index]));
  const currentPageImageLoading = Boolean(imageGenerationMode && IMAGE_PAGES.includes(pageIndex as typeof IMAGE_PAGES[number]) && !sceneImages[pageIndex]);

  const stopStoryMusic = useCallback(() => {
    if (!audioRef.current) return;

    audioRef.current.pause();
    audioRef.current.currentTime = 0;
    audioRef.current = null;
  }, []);

  const startStoryMusic = useCallback((genre: StoryMusicGenre = selectedMusicGenre) => {
    stopStoryMusic();
    const audio = new Audio(genre.audioSrc);
    audio.loop = true;
    audio.volume = genre.volume;
    audioRef.current = audio;
    void audio.play().catch(() => {
      setMusicState("paused");
      stopStoryMusic();
    });
  }, [selectedMusicGenre, stopStoryMusic]);

  function toggleStoryMusic() {
    const nextState = nextMusicState(musicState);
    setMusicState(nextState);
    if (nextState === "playing") {
      startStoryMusic(selectedMusicGenre);
    } else {
      stopStoryMusic();
    }
  }

  function selectMusicGenre(id: StoryMusicGenreId) {
    const nextGenre = getMusicGenre(id);
    setMusicGenreId(nextGenre.id);
    if (musicState === "playing") {
      startStoryMusic(nextGenre);
    }
  }

  // 화면의 동화 작업을 처음 상태로 (로그아웃·다시 만들기 허락 때)
  const resetWork = useCallback((keepChoices = false) => {
    if (!keepChoices) {
      setCharacter(defaultCharacter);
      setHeroName("");
      setGender("girl");
      setHeroAgeId(defaultHeroAgeId.girl);
      setHairColorId(defaultHairColor.id);
      setFeatureIds([]);
      setFeatureTab("pick");
      setFeatureText("");
      setCreatureMode(false);
      setCreatureText("");
      setTrait(defaultTrait);
      setPlace(defaultPlace);
      setEvents({
        opening: eventGroups.opening[0],
        development: eventGroups.development[0],
        climax: eventGroups.climax[0],
        ending: eventGroups.ending[0]
      });
      setCustomTrait("");
      setCustomPlace("");
      setArtStyle(defaultArtStyle);
      setCustomEvents({ opening: "", development: "", climax: "", ending: "" });
    }
    setSceneImages({});
    setImageGenerationMessage("");
    setPageIndex(0);
    setHasWork(false);
    setVideoPhase("idle");
    setVideoMessage("");
    setStoryVideoUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return null;
    });
  }, []);

  // 로그인한 사람의 보관된 동화를 불러온다. 없으면 빈 상태로 시작한다.
  async function openWorkFor(session: Pick<AdminSession, "role" | "student">) {
    const owner = workOwnerOf(session);
    setFileOwner(fileOwnerOf(session));
    setSessionSchool(session.role === "student" ? session.student?.school || "" : "");
    resetWork();
    setRestartPhase("idle");
    setWorkOwner(owner);
    const work = await loadWork<StoryWork>(owner);
    if (!work || !work.story?.pages?.length) return;
    setCharacter(work.character);
    setHeroName(work.heroName);
    setGender(work.gender);
    setHeroAgeId(work.heroAgeId);
    setHairColorId(work.hairColorId);
    setFeatureIds(work.featureIds);
    setFeatureTab(work.featureTab);
    setFeatureText(work.featureText);
    setCreatureMode(Boolean(work.creatureMode));
    setCreatureText(work.creatureText || "");
    setTrait(work.trait);
    setPlace(work.place);
    setEvents(work.events);
    setCustomTrait(work.customTrait);
    setCustomEvents(work.customEvents);
    setArtStyle(work.artStyle || defaultArtStyle);
    setStory(work.story);
    setSceneImages(work.sceneImages || {});
    setHasWork(true);
  }

  // 동화가 만들어진 뒤에는 글·그림이 바뀔 때마다 이 기기에 저장한다(튕겨도 이어서 만들기).
  useEffect(() => {
    if (!hasWork || !workOwner) return;
    const work: StoryWork = {
      character,
      heroName,
      gender,
      heroAgeId,
      hairColorId,
      featureIds,
      featureTab,
      featureText,
      creatureMode,
      creatureText,
      trait,
      place,
      events,
      customTrait,
      customEvents,
      artStyle,
      story,
      sceneImages
    };
    void saveWork(workOwner, work);
  }, [hasWork, workOwner, story, sceneImages, character, heroName, gender, heroAgeId, hairColorId, featureIds, featureTab, featureText, creatureMode, creatureText, trait, place, events, customTrait, customEvents, artStyle]);

  // "다시 만들기": 학생은 선생님(관리자) 허락이 있어야 한다. 허락되면 지금 동화를 지우고 주인공 고르기부터.
  const startOver = useCallback(async () => {
    await clearWork(workOwner);
    resetWork(true);
    setRestartPhase("idle");
    setCustomError("");
    // 사건 화면에서 막혔던 학생은 고른 내용 그대로 "동화 만들기"만 다시 누르면 된다.
    setStep(restartFromLimit ? "events" : "character");
    setRestartFromLimit(false);
  }, [workOwner, resetWork, restartFromLimit]);

  async function sendRestartRequest() {
    setRestartPhase("pending");
    const status = await requestRestart(classSessionToken);
    if (status === "approved") {
      await startOver();
    } else if (status !== "pending") {
      setRestartPhase("error");
    }
  }

  async function cancelRestartRequest() {
    setRestartPhase("idle");
    setRestartFromLimit(false);
    await cancelRestart(classSessionToken);
  }

  useEffect(() => {
    if (restartPhase !== "pending") return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      const status = await checkRestartStatus(classSessionToken);
      if (stopped) return;
      if (status === "approved") {
        stopped = true;
        await startOver();
      } else if (status === "denied") {
        setRestartPhase("denied");
      }
    }, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [restartPhase, classSessionToken, startOver]);

  const reset = useCallback(() => {
    stopStoryMusic();
    setMusicState("paused");
    setStep("attract");
    setPageIndex(0);
  }, [stopStoryMusic]);

  const logOut = useCallback(() => {
    stopStoryMusic();
    void requestAdminLogout(classSessionToken);
    clearAdminSession();
    setMusicState("paused");
    setClassId("");
    setClassSessionToken("");
    setIsAdmin(false);
    resetWork();
    setWorkOwner("");
    setFileOwner("");
    setSessionSchool("");
    setRestartPhase("idle");
    setStudentNumber("");
    setStudentName("");
    setAdminMode(false);
    setPasswordInput("");
    setClassLoginMessage("로그아웃했어요.");
    setImageGenerationMessage("");
    setPageIndex(0);
    setStep("login");
  }, [stopStoryMusic, classSessionToken, resetWork]);

  async function signInAsAdmin() {
    setClassLoginPending(true);
    setClassLoginMessage("로그인 중이에요.");
    const result = await requestAdminLogin(passwordInput);
    setClassLoginPending(false);
    setPasswordInput("");

    if (!result.ok || !result.sessionToken) {
      setClassLoginMessage(result.message);
      return;
    }

    const session = writeAdminSession({ role: "admin", adminId: result.adminId, sessionToken: result.sessionToken });
    setClassId(sessionLabel(session));
    setCoverAuthor(coverAuthorLine(session));
    setIsAdmin(session.role === "admin");
    void openWorkFor(session);
    setClassSessionToken(result.sessionToken);
    setClassLoginMessage(result.message);
    setStep("attract");
  }

  async function signInAsStudent() {
    setClassLoginPending(true);
    setClassLoginMessage("확인 중이에요.");
    const result = await requestStudentLogin({
      school: studentSchool,
      grade: studentGrade,
      classNo: studentClass,
      number: studentNumber,
      name: studentName
    });
    setClassLoginPending(false);

    if (!result.ok || !result.sessionToken || !result.student) {
      setClassLoginMessage(result.message);
      return;
    }

    const session = writeAdminSession({ role: "student", student: result.student, sessionToken: result.sessionToken });
    setClassId(sessionLabel(session));
    setCoverAuthor(coverAuthorLine(session));
    setIsAdmin(session.role === "admin");
    void openWorkFor(session);
    setClassSessionToken(result.sessionToken);
    setClassLoginMessage(result.message);
    setStep("attract");
  }

  useEffect(() => {
    checkProxyHealth().then(setHealth);
    try {
      window.localStorage.removeItem(legacySavedStoriesKey);
    } catch {
      // 저장소를 못 쓰는 브라우저면 넘어간다.
    }
    void pruneOldWorks();
    clearRetiredClassSessions();

    const session = readAdminSession();
    if (!session) return;

    let cancelled = false;
    // 저장된 토큰이라도 서버에 다시 물어본다. 서버가 모르는 토큰이면 로그인 화면에 머문다.
    verifyAdminSession(session.sessionToken).then((valid) => {
      if (cancelled) return;

      if (!valid) {
        clearAdminSession();
        return;
      }

      setClassId(sessionLabel(session));
      setCoverAuthor(coverAuthorLine(session));
      setIsAdmin(session.role === "admin");
      void openWorkFor(session);
      setClassSessionToken(session.sessionToken);
      setStep("attract");
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (step !== "login") return;
    const frame = titleFrameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    // 기준: 영상 폭 1280px일 때 상자 배율 1. 너무 작거나 커지지 않게 제한한다.
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setTitleScale(Math.min(1.5, Math.max(0.7, width / 1280)));
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [step]);

  // 무동작 자동 복귀(유휴 타이머)는 제거했다.
  // 학생이 "처음으로" 버튼을 직접 누르기 전까지 진행 상황을 그대로 유지한다.

  useEffect(() => {
    if (step === "result") return undefined;

    stopStoryMusic();
    setMusicState("paused");
    return undefined;
  }, [step, stopStoryMusic]);

  async function createStory() {
    const storySelection = selection;
    setStep("loading");
    setPageIndex(0);
    setSceneImages({});
    setImageGenerationMode(null);
    setImageGenerationMessage("");
    let result: StoryResult;
    try {
      result = await generateStory(storySelection, { classId, sessionToken: classSessionToken }, grade);
    } catch (error) {
      // 사용 횟수 초과(특별 아이디의 횟수 제한 등): 만들지 않고 안내 후 사건 선택 화면으로 되돌린다.
      if ((error as { code?: string })?.code === "usage_limit") {
        setStep("events");
        setCustomError(
          (error as Error).message || "이미 동화를 만들었어요. 새로 만들려면 선생님께 허락을 받아 주세요."
        );
        setRestartFromLimit(true);
        setRestartPhase("confirm");
        return;
      }
      if ((error as { code?: string })?.code === "unsafe_input") {
        setStep("events");
        setCustomError((error as Error).message);
        return;
      }
      throw error;
    }
    setStory(result);
    setHasWork(true);
    setStep("result");
  }

  async function generateStoryImages(indices: readonly number[], mode: Exclude<ImageGenerationMode, null>) {
    if (imageGenerationMode) return sceneImages;

    setImageGenerationMode(mode);
    setImageGenerationMessage("");
    let nextImages = { ...sceneImages };

    const todo = indices.filter((index) => !nextImages[index] && story.pages[index]);
    const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    try {
      let stopped = false;
      for (let n = 0; n < todo.length && !stopped; n += 1) {
        const index = todo[n];
        const scene = story.pages[index];
        const label = todo.length > 1 ? `그림 ${n + 1}/${todo.length}` : "그림";
        let busyTries = 0;
        let errorTries = 0;

        while (true) {
          setImageGenerationMessage(`${label} 만드는 중이에요… 금삼이가 열심히 그리고 있어요.`);
          const image = await generateSceneImage(selection, scene, index, mode, { classId, sessionToken: classSessionToken });

          if (isGeneratedSceneImage(image)) {
            nextImages = { ...nextImages, [index]: image.imageDataUrl };
            setSceneImages(nextImages);
            break;
          }

          // 친구들이 많아 순서를 기다려야 할 때: 안내를 보여 주고 자동으로 다시 줄을 선다 (최대 약 8분)
          if (image && "error" in image && image.error === "image_busy" && busyTries < 12) {
            busyTries += 1;
            const waiting = image.waiting ? ` (지금 기다리는 그림 ${image.waiting}장)` : "";
            setImageGenerationMessage(`${label}: 친구들이 많아 순서를 기다리는 중이에요${waiting}. 화면을 그대로 두세요.`);
            await wait(Math.max(2, image.retryAfterSeconds || 3) * 1000);
            continue;
          }

          // 연결이 잠깐 끊기거나 한 번 실패한 경우: 두 번까지 조용히 다시 시도
          if (image && "error" in image && (image.error === "network_error" || image.error === "image_provider_failed") && errorTries < 2) {
            errorTries += 1;
            await wait(4000 * errorTries);
            continue;
          }

          setImageGenerationMessage(image?.message || "그림을 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.");
          stopped = true;
          break;
        }
      }

      if (!stopped) setImageGenerationMessage("");
      return nextImages;
    } finally {
      setImageGenerationMode(null);
    }
  }

  async function generateCoverImage() {
    await generateStoryImages([0], "cover");
  }

  async function generatePrintableImages() {
    return generateStoryImages(IMAGE_PAGES, "print");
  }
  async function printStorybook() {
    const imagesForPrint = printableImagesReady ? sceneImages : await generatePrintableImages();
    const file = await generateStoryPdf({
      title: pdfMetadata.title,
      author: coverAuthor,
      footer: `배경: ${place.name}`,
      pages: story.pages,
      images: imagesForPrint,
      filename: pdfMetadata.filename
    });
    if (!file) {
      setImageGenerationMessage("PDF를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.");
      return;
    }
    const url = URL.createObjectURL(file);
    saveBlobUrl(url, file.name);
    setPdfDone((current) => {
      if (current) URL.revokeObjectURL(current.url);
      return { file, url };
    });
    setShowFolderSteps(false);
  }

  // 태블릿: 공유 창으로 "파일에 저장"이나 다른 앱(패들렛 앱 등)으로 바로 보낼 수 있다
  const canShareFile = Boolean(
    pdfDone && typeof navigator !== "undefined" && navigator.canShare?.({ files: [pdfDone.file] })
  );
  async function sharePdf() {
    if (!pdfDone) return;
    try {
      await navigator.share({ files: [pdfDone.file], title: pdfDone.file.name });
    } catch {
      // 학생이 공유 창을 닫은 경우
    }
  }

  // 만들어 둔 영상(blob URL)을 파일로 내려받기
  function saveBlobUrl(url: string, fileName: string) {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  // 6쪽을 하나의 영상으로 묶는다. autoDownload=true면 만들자마자 바로 다운로드.
  // 만든 영상은 storyVideoUrl에 보관해 미리보기 재생과 다운로드에 함께 쓴다.
  async function makeStoryVideo(autoDownload: boolean) {
    if (videoPhase === "render") return;
    setVideoPhase("render");
    setVideoMessage("동화를 영상으로 묶고 있어요… 끝날 때까지 화면을 켜 두세요.");
    try {
      const allImages = printableImagesReady ? sceneImages : await generatePrintableImages();
      const imageList = IMAGE_PAGES.map((i) => allImages[i] || null);

      const result = await buildStoryVideo({
        title: pdfMetadata.title,
        footer: `${place.name} · ${classId || "연습 아이디"}`,
        pages: story.pages,
        images: imageList,
        animatedIndex: -1,
        animatedVideoUrl: "",
        musicSrc: selectedMusicGenre.audioSrc,
        musicVolume: selectedMusicGenre.volume,
        onProgress: (ratio) => setVideoMessage(`동화를 영상으로 묶고 있어요… (${Math.round(ratio * 100)}%)`)
      });

      const url = URL.createObjectURL(result.blob);
      const fileName = pdfMetadata.filename.replace(/\.pdf$/i, `.${result.ext}`);
      // 이전 미리보기 영상이 있으면 메모리 정리
      if (storyVideoUrl) URL.revokeObjectURL(storyVideoUrl);
      setStoryVideoUrl(url);
      setStoryVideoName(fileName);

      if (autoDownload) {
        saveBlobUrl(url, fileName);
        setVideoMessage("영상을 저장했어요! 🎬 (아래에서 다시 보기도 돼요)");
      } else {
        setVideoMessage("미리보기가 준비됐어요! 아래에서 재생해 보고 다운로드하세요. ▶️");
      }
      setVideoPhase("ready");
    } catch (e) {
      setVideoPhase("ready");
      setVideoMessage(e instanceof Error ? e.message : "영상으로 묶는 중 문제가 생겼어요.");
    }
  }

  // 이미 만들어 둔 미리보기 영상을 그대로 다운로드(다시 만들지 않음)
  function downloadBuiltVideo() {
    if (!storyVideoUrl) return;
    saveBlobUrl(storyVideoUrl, storyVideoName || "story.mp4");
    setVideoMessage("영상을 저장했어요! 🎬");
  }

  function move(delta: number) {
    if (delta > 0 && step === "character" && isBlockedCustomChoice(heroName)) {
      setCustomError("주인공 이름에 쓸 수 없는 말이 있어요. 다른 이름을 써 주세요.");
      return;
    }
    if (delta > 0 && step === "character" && creatureMode && (!creatureTrimmed || creatureBlocked)) {
      setCustomError(creatureBlocked ? "동물·사물에 쓸 수 없는 말이 있어요. 다른 표현으로 써 주세요." : "어떤 동물이나 사물인지 써 주세요.");
      return;
    }
    const next = stepOrder[currentStepIndex + delta];
    setCustomError("");
    if (next) setStep(next);
  }

  function updateEvent(key: keyof StorySelection["events"], value: Choice) {
    setEvents((current) => ({ ...current, [key]: value }));
  }

  function applyCustomTrait() {
    const label = sanitizeCustomChoice(customTrait);
    if (!label) return;
    if (isBlockedCustomChoice(label)) {
      setCustomError("다른 표현으로 써 주세요.");
      return;
    }

    setTrait({ id: `custom-trait-${Date.now()}`, label });
    setCustomTrait("");
    setCustomError("");
  }

  // 장소 직접 쓰기: 고른 장소를 바꾼다(장소는 언제나 한 곳만)
  function applyCustomPlace() {
    const label = sanitizeCustomChoice(customPlace);
    if (!label) return;
    if (isBlockedCustomChoice(label)) {
      setCustomError("다른 표현으로 써 주세요.");
      return;
    }

    setPlace({ id: `custom-place-${Date.now()}`, name: label, sceneKey: "custom", color: "#7B3FE4", imageSrc: "" });
    setCustomPlace("");
    setCustomError("");
  }

  function applyCustomEvent(key: keyof StorySelection["events"]) {
    const label = sanitizeCustomChoice(customEvents[key]);
    if (!label) return;
    if (isBlockedCustomChoice(label)) {
      setCustomError("다른 표현으로 써 주세요.");
      return;
    }

    updateEvent(key, { id: `custom-${key}-${Date.now()}`, label });
    setCustomEvents((current) => ({ ...current, [key]: "" }));
    setCustomError("");
  }

  return (
    <main className="h-[100dvh] overflow-hidden bg-[#090D20] text-white">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_18%_12%,rgba(255,126,72,0.24),transparent_34%),radial-gradient(circle_at_82%_10%,rgba(45,107,255,0.24),transparent_32%),radial-gradient(circle_at_50%_90%,rgba(125,232,255,0.16),transparent_45%),linear-gradient(180deg,#151936_0%,#090D20_100%)]" />
      {step === "login" ? (
        <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#1B1236]" aria-hidden="true">
          {/* 화면과 영상 비율이 달라 생기는 빈 띠를 같은 그림을 흐리게 깔아 채운다 */}
          <img src={titlePortrait ? "/images/title-portrait-poster.jpg" : "/images/title01-poster.jpg"} alt="" className="h-full w-full scale-110 object-cover opacity-60 blur-2xl" />
        </div>
      ) : null}
      {step === "attract" ? (
        <div className="pointer-events-none fixed inset-0 overflow-hidden bg-[#0E0A24]" aria-hidden="true">
          {/* 시작 화면 배경: 타이틀 그림을 어둡게 낮춘 것 (글자가 잘 보이도록) */}
          {titlePortrait ? (
            <>
              {/* 세로 화면: 그림 전체가 보이게 폭에 맞추고, 남는 위아래는 같은 그림을 흐리게 */}
              <img src="/images/attract-bg-portrait.jpg" alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-70 blur-2xl" />
              <img src="/images/attract-bg-portrait.jpg" alt="" className="absolute inset-0 h-full w-full object-contain" />
            </>
          ) : (
            <img src="/images/attract-bg.jpg" alt="" className="h-full w-full object-cover" />
          )}
          {/* 글자 뒤 가운데를 조금 더 어둡게 해서 배경 그림 속 제목과 겹쳐도 잘 읽히게 */}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_42%,rgba(8,6,24,0.62),rgba(8,6,24,0.25)_45%,transparent_70%)]" />
        </div>
      ) : null}
      <div className={(step === "login" || step === "attract" ? "hidden " : "") + "pointer-events-none fixed inset-6 rounded-[34px] border-4 border-[#244DFF] shadow-[inset_0_0_0_3px_rgba(255,177,93,0.85),0_0_34px_rgba(36,77,255,0.42)]"} />

      {pdfDone ? (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/65 p-4" role="dialog" aria-modal="true" aria-label="PDF 저장 완료">
          <div className="w-full max-w-xl rounded-[28px] border-2 border-[#FFB15D]/80 bg-[#111936] p-5 text-center text-white shadow-[0_0_36px_rgba(45,107,255,0.35)] sm:p-6">
            <img src="/images/geumsami.png" alt="" aria-hidden="true" className="mx-auto h-16 w-16 object-contain" draggable={false} />
            <h2 className="mt-1 text-2xl font-black">PDF를 저장했어요!</h2>
            <p className="mt-2 text-sm font-bold text-[#C9E9F5]">저장된 파일 이름</p>
            <p className="mt-1 break-all rounded-xl bg-[#0B1029] px-3 py-2 text-lg font-black text-[#FFE9B0]">{pdfDone.file.name}</p>

            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setShowFolderSteps((current) => !current)}
                className="min-h-12 rounded-2xl border-2 border-[#FFB15D]/80 bg-[#F0633C] px-4 text-lg font-black"
              >
                📂 폴더 열기
              </button>
              <button
                type="button"
                onClick={() => window.open(pdfDone.url, "_blank")}
                className="min-h-12 rounded-2xl border-2 border-[#73DFFF]/55 bg-[#101A38] px-4 text-lg font-black"
              >
                PDF 바로 보기
              </button>
            </div>

            {showFolderSteps ? (
              <div className="mt-3 rounded-2xl border border-[#73DFFF]/30 bg-[#0B1029] p-4 text-left">
                <p className="font-black text-[#FFE9B0]">{deviceNames[detectDevice()]}에서 파일 찾기</p>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-[15px] font-bold leading-relaxed text-[#DDFBFF]">
                  {folderSteps(detectDevice()).map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                {canShareFile ? (
                  <button type="button" onClick={sharePdf} className="mt-3 min-h-11 w-full rounded-xl border border-[#73DFFF]/45 bg-[#101A38] px-4 font-black">
                    다른 곳에 저장하거나 보내기
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="mt-4 rounded-2xl border border-[#7B3FE4]/60 bg-[#2E2442]/70 p-4 text-left">
              <p className="font-black text-[#FFE9B0]">패들렛에 올리기</p>
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-[15px] font-bold leading-relaxed text-[#DDFBFF]">
                {padletUploadSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <PadletButton className="mt-3 w-full" />
            </div>

            <button
              type="button"
              onClick={() => setPdfDone(null)}
              className="mt-4 min-h-12 rounded-2xl border-2 border-[#73DFFF]/55 bg-[#101A38] px-8 text-lg font-black"
            >
              닫기
            </button>
          </div>
        </div>
      ) : null}

      {restartPhase !== "idle" ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/65 p-4" role="dialog" aria-modal="true" aria-label="다시 만들기">
          <div className="w-full max-w-lg rounded-[28px] border-2 border-[#FFB15D]/80 bg-[#111936] p-6 text-center text-white shadow-[0_0_36px_rgba(45,107,255,0.35)]">
            <img src="/images/geumsami.png" alt="" aria-hidden="true" className="mx-auto h-20 w-20 object-contain" draggable={false} />
            {restartPhase === "confirm" ? (
              <>
                <h2 className="mt-2 text-2xl font-black">처음부터 다시 만들까요?</h2>
                <p className="mt-3 break-keep text-lg font-bold leading-relaxed text-[#DDFBFF]">
                  {restartFromLimit
                    ? "이미 동화를 한 편 만들었어요. 새로 만들려면 선생님 허락이 필요해요. 허락되면 지금 고른 내용으로 바로 만들 수 있어요."
                    : isAdmin
                      ? "지금 만든 동화와 그림은 지워져요."
                      : "선생님께 허락을 받으면 지금 만든 동화와 그림은 지워지고 주인공 고르기부터 다시 시작해요."}
                </p>
                <div className="mt-5 flex justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setRestartPhase("idle");
                      setRestartFromLimit(false);
                    }}
                    className="min-h-14 rounded-2xl border-2 border-[#73DFFF]/55 bg-[#101A38] px-6 text-lg font-black"
                  >
                    그만두기
                  </button>
                  <button type="button" onClick={sendRestartRequest} className="min-h-14 rounded-2xl border-2 border-[#FFB15D]/80 bg-[#F0633C] px-6 text-lg font-black">
                    {isAdmin ? "다시 만들기" : "선생님께 요청하기"}
                  </button>
                </div>
              </>
            ) : restartPhase === "pending" ? (
              <>
                <h2 className="mt-2 text-2xl font-black">선생님 허락을 기다리고 있어요</h2>
                <p className="mt-3 break-keep text-lg font-bold leading-relaxed text-[#DDFBFF]">
                  손을 들고 선생님께 말씀드려 주세요.
                  <br />
                  허락되면 자동으로 다시 시작해요.
                </p>
                <div className="mx-auto mt-4 h-10 w-10 animate-spin rounded-full border-4 border-[#73DFFF]/30 border-t-[#FFB15D]" />
                <button type="button" onClick={cancelRestartRequest} className="mt-5 min-h-12 rounded-2xl border-2 border-[#73DFFF]/55 bg-[#101A38] px-6 font-black">
                  요청 취소
                </button>
              </>
            ) : (
              <>
                <h2 className="mt-2 text-2xl font-black">{restartPhase === "denied" ? "이번에는 지금 동화를 완성해요" : "요청을 보내지 못했어요"}</h2>
                <p className="mt-3 break-keep text-lg font-bold leading-relaxed text-[#DDFBFF]">
                  {restartPhase === "denied"
                    ? "선생님이 이번에는 다시 만들기를 허락하지 않았어요. 만든 동화로 그림을 완성하고 PDF로 저장해 보세요."
                    : "인터넷 연결을 확인하고 잠시 뒤 다시 눌러 주세요."}
                </p>
                <button type="button" onClick={() => setRestartPhase("idle")} className="mt-5 min-h-14 rounded-2xl border-2 border-[#FFB15D]/80 bg-[#F0633C] px-8 text-lg font-black">
                  확인
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      <section className={["relative grid h-full min-h-0 overflow-hidden p-5 sm:p-6 lg:p-8", step === "login" || step === "attract" ? "grid-rows-1" : "grid-rows-[auto_minmax(0,1fr)]"].join(" ")}>
        {step !== "login" && step !== "attract" ? (
          <header className="z-10 mx-auto flex w-full max-w-[1560px] flex-wrap items-center justify-between gap-3 pb-2">
            <div className="flex items-center gap-4">
              <img
                src="/images/geumsami.png"
                alt=""
                aria-hidden="true"
                className="h-16 w-16 shrink-0 object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.28)]"
                draggable={false}
              />
              <div>
                <h1 className="mt-1 text-2xl font-black text-white drop-shadow-[0_0_16px_rgba(125,232,255,0.32)] sm:text-3xl">
                  AI와 함께 만드는 나만의 동화책
                </h1>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {step !== "loading" && step !== "result" ? <Progress activeStep={step} /> : null}
              {step === "result" ? (
                <div className="flex items-center gap-2">
                  <HeaderActionButton onClick={reset}>
                    처음으로 <HomeIcon className="h-5 w-5" />
                  </HeaderActionButton>
                  <HeaderActionButton onClick={() => setRestartPhase("confirm")}>
                    다시 만들기 <ArrowPathIcon className="h-5 w-5" />
                  </HeaderActionButton>
                </div>
              ) : null}
              {classId ? (
                <div className="rounded-full border border-[#FFB15D]/45 bg-[#2E2442]/82 px-4 py-2 text-sm font-black text-[#FFE9B0]">
                  {classId}
                </div>
              ) : null}
              {padletUrl ? (
                <a
                href={padletUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border-2 border-[#FFB15D]/80 bg-[#7B3FE4] px-4 text-sm font-black text-white shadow-[0_0_18px_rgba(123,63,228,0.35)] active:scale-[0.98]"
              >
                📌 패들렛<span className="hidden xl:inline"> 바로가기</span>
              </a>
              ) : null}
              <StatusPill health={health} />
            </div>
          </header>
        ) : null}

        {step === "login" ? (
          <div className="relative z-10 min-h-0">
            {/* 영상 전체가 보이도록 화면에 맞춰 줄인 틀 (가로 16:9 / 세로 9:16) */}
            <div
              ref={titleFrameRef}
              className={[
                "fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
                titlePortrait ? "aspect-[9/16] w-[min(100vw,calc(100dvh*9/16))]" : "aspect-video w-[min(100vw,calc(100dvh*16/9))]"
              ].join(" ")}
            >
              <video
                key={titlePortrait ? "title-video-portrait" : "title-video"}
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                src={titlePortrait ? "/videos/title-portrait.mp4" : "/videos/title01.mp4"}
                poster={titlePortrait ? "/images/title-portrait-poster.jpg" : "/images/title01-poster.jpg"}
                autoPlay
                muted
                playsInline
                preload="auto"
                aria-hidden="true"
              />
            {/* 타이틀 영상의 가운데 빈 하늘(제목 아래, 양옆 인물 사이)에 들어가는 로그인 상자 */}
            <div
              className={
                titlePortrait
                  ? "absolute left-1/2 top-[29.5%] z-10 w-[90%] max-w-[460px] -translate-x-1/2"
                  : "absolute left-1/2 top-[57%] z-10 w-[400px] max-w-[calc(100vw-32px)]"
              }
              style={titlePortrait ? undefined : { transform: `translate(-50%, -50%) scale(${titleScale})` }}
            >
              {adminMode ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!classLoginPending) void signInAsAdmin();
                  }}
                  className="grid w-full gap-2 rounded-[20px] border border-[#FFB15D]/45 bg-[#0B1029]/75 px-4 py-3 text-left shadow-[0_14px_36px_rgba(0,0,0,0.45)] backdrop-blur-md"
                >
                  <p className="text-sm font-black text-[#FFE9B0]">관리자 입장</p>
                  <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]" htmlFor="admin-password">
                    관리자 비밀번호
                    <input
                      id="admin-password"
                      name="password"
                      type="password"
                      inputMode="numeric"
                      autoComplete="current-password"
                      autoFocus
                      value={passwordInput}
                      onChange={(event) => setPasswordInput(event.target.value)}
                      className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                    />
                  </label>
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <button type="submit" disabled={classLoginPending} className="mt-0.5 min-h-11 rounded-xl border-2 border-[#FFB15D] bg-[#F0633C] px-4 text-base font-black text-white shadow-[0_0_20px_rgba(240,99,60,0.26)] active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-[#6B5C72]">
                      {classLoginPending ? "확인 중" : "관리자로 입장"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAdminMode(false);
                        setPasswordInput("");
                        setClassLoginMessage("");
                      }}
                      className="mt-0.5 min-h-11 rounded-xl border border-[#73DFFF]/35 px-3 text-sm font-black text-[#DDFBFF] active:scale-[0.98]"
                    >
                      돌아가기
                    </button>
                  </div>
                  {classLoginMessage ? <p className="text-center text-sm font-black text-[#FFD073]">{classLoginMessage}</p> : null}
                </form>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!classLoginPending) void signInAsStudent();
                  }}
                  className="grid w-full gap-2 rounded-[20px] border border-[#FFB15D]/45 bg-[#0B1029]/75 px-4 py-3 text-left shadow-[0_14px_36px_rgba(0,0,0,0.45)] backdrop-blur-md"
                >
                  {titlePortrait ? null : <p className="text-center text-xl font-black text-[#FFE9B0]">나를 소개해요</p>}
                  <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                    <span className={titlePortrait ? "sr-only" : ""}>학교명</span>
                    <select
                      name="school-select"
                      value={
                        schoolDirect || (studentSchool && !allSchoolOptions.includes(studentSchool))
                          ? directSchoolValue
                          : studentSchool
                      }
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value === directSchoolValue) {
                          setSchoolDirect(true);
                          setStudentSchool("");
                        } else {
                          setSchoolDirect(false);
                          setStudentSchool(value);
                        }
                      }}
                      className={[
                        "min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black outline-none focus:border-[#FFB15D]",
                        studentSchool || schoolDirect ? "text-white" : "text-[#D4F5FF]/45"
                      ].join(" ")}
                    >
                      <option value="" disabled className="bg-[#151F41] text-[#D4F5FF]">
                        학교를 골라 주세요
                      </option>
                      {Object.entries(schoolOptions).map(([group, names]) => (
                        <optgroup key={group} label={group} className="bg-[#0B1029] text-[#FFE9B0]">
                          {names.map((name) => (
                            <option key={name} value={name} className="bg-[#151F41] text-white">
                              {name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      <option value={directSchoolValue} className="bg-[#151F41] text-white">
                        직접 입력
                      </option>
                    </select>
                  </label>
                  {schoolDirect || (studentSchool && !allSchoolOptions.includes(studentSchool)) ? (
                    <input
                      name="school"
                      autoComplete="off"
                      autoFocus
                      placeholder="학교명을 직접 적어 주세요 (예: 금산초등학교)"
                      value={studentSchool}
                      onChange={(event) => setStudentSchool(sanitizeFeatureText(event.target.value).replace(/^\s+/, "").slice(0, 20))}
                      className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                    />
                  ) : null}
                  {isNicknameSchool(studentSchool) ? (
                    <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                      <span className={titlePortrait ? "sr-only" : ""}>닉네임</span>
                      <input
                        name="nickname"
                        autoComplete="off"
                        placeholder="닉네임 (예: 별빛토끼)"
                        value={studentName}
                        onChange={(event) => setStudentName(sanitizeFeatureText(event.target.value).slice(0, 10))}
                        className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                    </label>
                  ) : (
                  <div className="grid grid-cols-[1fr_1fr_1fr_2fr] gap-2">
                    <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                      <span className={titlePortrait ? "sr-only" : ""}>학년</span>
                      <input
                        name="grade"
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder={titlePortrait ? "학년" : "4"}
                        value={studentGrade}
                        onChange={(event) => setStudentGrade(event.target.value.replace(/[^1-6]/g, "").slice(0, 1))}
                        className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                    </label>
                    <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                      <span className={titlePortrait ? "sr-only" : ""}>반</span>
                      <input
                        name="class"
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder={titlePortrait ? "반" : "2"}
                        value={studentClass}
                        onChange={(event) => setStudentClass(event.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
                        className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                    </label>
                    <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                      <span className={titlePortrait ? "sr-only" : ""}>번호</span>
                      <input
                        name="number"
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder={titlePortrait ? "번호" : "12"}
                        value={studentNumber}
                        onChange={(event) => setStudentNumber(event.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
                        className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                    </label>
                    <label className="grid gap-0.5 text-xs font-black text-[#D4F5FF]">
                      <span className={titlePortrait ? "sr-only" : ""}>이름</span>
                      <input
                        name="student-name"
                        autoComplete="off"
                        placeholder={titlePortrait ? "이름" : "홍길동"}
                        value={studentName}
                        onChange={(event) => setStudentName(sanitizeFeatureText(event.target.value).slice(0, 10))}
                        className="min-h-10 w-full min-w-0 rounded-xl border-2 border-[#73DFFF]/30 bg-[#151F41]/90 px-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                    </label>
                  </div>
                  )}
                  <button type="submit" disabled={classLoginPending} className="mt-0.5 min-h-11 rounded-xl border-2 border-[#FFB15D] bg-[#F0633C] px-4 text-base font-black text-white shadow-[0_0_20px_rgba(240,99,60,0.26)] active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-[#6B5C72]">
                    {classLoginPending ? "확인 중" : "동화 만들기 시작"}
                  </button>
                  {classLoginMessage ? <p className="text-center text-sm font-black text-[#FFD073]">{classLoginMessage}</p> : null}
                </form>
              )}
            </div>
            </div>
            {!adminMode ? (
              <button
                type="button"
                onClick={() => {
                  setAdminMode(true);
                  setClassLoginMessage("");
                }}
                className="fixed left-3 top-3 z-20 inline-flex min-h-9 items-center justify-center rounded-xl border border-[#73DFFF]/30 bg-[#101A38]/55 px-3 text-xs font-black text-[#DDFBFF]/75 active:scale-[0.98]"
              >
                관리자
              </button>
            ) : null}
          </div>
        ) : step === "attract" ? (
          <div className="relative z-10 grid min-h-0 overflow-hidden">
            <div className="z-10 grid min-h-0 place-items-center px-3 py-3 text-center">
              <span className="relative flex h-full min-h-0 w-full max-w-[1120px] flex-col items-center justify-center gap-3 rounded-[34px] px-6 py-4 sm:px-10">
                <span className="pointer-events-none absolute left-[8%] top-[14%] h-20 w-20 rounded-full border border-[#7DFFD4]/25" />
                <span className="pointer-events-none absolute right-[10%] top-[20%] h-28 w-28 rounded-full border border-[#FFB15D]/25" />
                <span className="pointer-events-none absolute bottom-[12%] left-[18%] h-3 w-3 rotate-45 bg-[#FFE17A] shadow-[0_0_20px_rgba(255,225,122,0.7)]" />
                <span className="pointer-events-none absolute bottom-[22%] right-[20%] h-4 w-4 rotate-45 bg-[#7DFFD4] shadow-[0_0_22px_rgba(125,255,212,0.68)]" />

                <span className="flex flex-col items-center gap-2">
                  <span className="break-keep text-balance text-[clamp(26px,3.4vw,52px)] font-black leading-tight text-white drop-shadow-[0_0_20px_rgba(125,232,255,0.28)]">
                    AI와 함께 만드는 나만의 동화책
                  </span>
                </span>

                <span className="mt-1 text-[clamp(54px,7.4vw,96px)] font-black leading-none text-white drop-shadow-[0_0_38px_rgba(125,232,255,0.36)]">
                  동화 만들기
                </span>

                <span className="mt-1 flex flex-col-reverse items-center justify-center gap-1 sm:flex-row sm:gap-2">
                  <span className="relative block shrink-0">
                    <span className="absolute inset-x-[18%] bottom-1 h-8 rounded-full bg-[#050914]/55 blur-xl" />
                    <GeumsamiNarrator className="relative h-[clamp(150px,26vh,280px)] w-auto object-contain drop-shadow-[0_24px_34px_rgba(0,0,0,0.36)]" />
                  </span>
                  <span className="relative max-w-[min(440px,88vw)] break-keep rounded-2xl sm:max-w-[min(440px,52vw)] border-2 border-[#FFB15D]/75 bg-white px-5 py-4 text-left text-[clamp(17px,1.6vw,24px)] font-black leading-snug text-[#24304B] shadow-[0_14px_28px_rgba(0,0,0,0.24)]">
                    <span className="absolute -bottom-3 left-1/2 h-5 w-5 -translate-x-1/2 rotate-[-45deg] border-b-2 border-l-2 border-[#FFB15D]/75 bg-white sm:-left-3 sm:bottom-auto sm:top-1/2 sm:translate-x-0 sm:-translate-y-1/2 sm:rotate-45" />
                    안녕! 내 이름은 금삼이야.
                    <br />
                    나와 함께 동화 만들기를 해 보자.
                    <br />
                    준비되었으면 버튼을 눌러 줘!
                  </span>
                </span>
                {hasWork ? (
                  <span className="flex flex-col items-center gap-2">
                    <span className="flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setPageIndex(0);
                          setStep("result");
                        }}
                        className="min-h-16 rounded-[22px] border-2 border-[#FFB15D]/80 bg-[#F0633C] px-12 text-[clamp(20px,2.2vw,30px)] font-black text-white shadow-[0_16px_34px_rgba(240,99,60,0.32)] transition hover:-translate-y-1 active:scale-[0.98]"
                      >
                        이어서 만들기
                      </button>
                      <button
                        type="button"
                        onClick={() => setRestartPhase("confirm")}
                        className="min-h-16 rounded-[22px] border-2 border-[#73DFFF]/55 bg-[#101A38]/88 px-8 text-[clamp(17px,1.8vw,24px)] font-black text-[#DDFBFF] transition hover:-translate-y-1 active:scale-[0.98]"
                      >
                        다시 만들기
                      </button>
                    </span>
                    <span className="text-sm font-bold text-[#DDFBFF]/85">만들던 동화가 있어요. 이어서 그림을 만들고 PDF로 저장해요.</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setStep("character")}
                    className="min-h-16 rounded-[22px] border-2 border-[#FFB15D]/80 bg-[#F0633C] px-12 text-[clamp(20px,2.2vw,30px)] font-black text-white shadow-[0_16px_34px_rgba(240,99,60,0.32)] transition hover:-translate-y-1 active:scale-[0.98]"
                  >
                    동화 만들기 시작
                  </button>
                )}

              </span>
            </div>
            {classId ? (
              <span className="absolute bottom-8 right-10 z-20 flex gap-2">
                {padletUrl ? (
                  <a
                  href={padletUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-2xl border-2 border-[#FFB15D]/80 bg-[#7B3FE4] px-4 text-sm font-black text-white shadow-[0_0_18px_rgba(123,63,228,0.35)] active:scale-[0.98]"
              >
                  📌 패들렛 바로가기
              </a>
                ) : null}
                {isAdmin ? (
                  <a
                    href="/story/admin"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-[#FFB15D]/70 bg-[#101A38]/86 px-4 text-sm font-black text-[#FFE2C2] shadow-[0_0_18px_rgba(255,177,93,0.16)] active:scale-[0.98]"
                  >
                    현황판
                  </a>
                ) : null}
                <button
                  type="button"
                  onClick={logOut}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-[#73DFFF]/45 bg-[#101A38]/86 px-4 text-sm font-black text-[#DDFBFF] shadow-[0_0_18px_rgba(125,232,255,0.16)] active:scale-[0.98]"
                >
                  <ArrowPathIcon className="h-4 w-4" /> 로그아웃
                </button>
              </span>
            ) : null}
          </div>
        ) : (
          <div className={["z-10 mx-auto grid h-full min-h-0 w-full max-w-[1560px] overflow-hidden", step === "result" && showVideoTools ? "grid-rows-[minmax(0,1fr)_auto] gap-2" : "grid-rows-1"].join(" ")}>
            <div className="grid min-h-0 w-full grid-cols-1 gap-4 overflow-hidden py-1 lg:grid-cols-[minmax(0,0.95fr)_minmax(520px,1.15fr)] lg:items-stretch">
              <div className="relative min-h-0 overflow-hidden rounded-[30px] border-2 border-[#FFB15D]/80 bg-[#111936]/78 shadow-[0_0_36px_rgba(45,107,255,0.28)]">
                <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(125,232,255,0.18),transparent_40%),linear-gradient(180deg,rgba(255,255,255,0.05),rgba(255,255,255,0))]" />
                <KioskArtwork imageSrc={kioskArtworkImageSrc} generatedImage={currentSceneImage} guideText={mascotGuide} />
                {step === "result" ? (
                  <div className="pointer-events-none absolute inset-x-6 bottom-5 z-20 rounded-2xl border border-[#73DFFF]/30 bg-[#080D1F]/72 p-4 text-center font-black text-[#E8FCFF] shadow-[0_0_18px_rgba(125,232,255,0.18)] backdrop-blur">
                    {pageIndex + 1} / {story.pages.length}쪽
                  </div>
                ) : null}
              </div>

              <div className="flex min-h-0 flex-col justify-start overflow-y-auto overflow-x-hidden rounded-[30px] border-2 border-[#244DFF]/75 bg-[#101A38]/78 p-4 shadow-[0_0_34px_rgba(36,77,255,0.26)] backdrop-blur lg:p-5">
                {step === "character" ? (
                  <div className="space-y-3">
                    <div>
                      <p className="text-base font-black text-[#7DFFD4]">1단계</p>
                      <h2 className="text-3xl font-black">주인공을 만들어요</h2>
                    </div>

                    <div className="grid gap-2">
                      <p className="text-sm font-black text-[#FFE9B0]">이름</p>
                      <input
                        value={heroName}
                        onChange={(event) => setHeroName(sanitizeTypingChoice(event.target.value))}
                        maxLength={12}
                        placeholder="예: 가야 (친구 이름 말고 상상한 이름을 써요)"
                        className="min-h-12 w-full rounded-xl border border-[#73DFFF]/25 bg-[#151F41] px-4 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                      />
                      {customError && step === "character" ? <p className="text-xs font-black text-[#FFD073]">{customError}</p> : null}
                    </div>

                    <div className="grid gap-2">
                      <p className="text-sm font-black text-[#FFE9B0]">유형</p>
                      <div className="grid grid-cols-5 gap-2">
                        {heroTypes.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={!creatureMode && gender === item.id}
                            onClick={() => {
                              if (gender !== item.id) setHeroAgeId(defaultHeroAgeId[item.id]);
                              setGender(item.id);
                              setCreatureMode(false);
                            }}
                            className={[
                              "min-h-12 break-keep rounded-xl border-2 px-1 text-sm font-black leading-tight transition active:scale-[0.98] sm:text-base",
                              !creatureMode && gender === item.id
                                ? "border-[#FFB15D] bg-[#F0633C] text-white"
                                : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                            ].join(" ")}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid gap-2">
                      <button
                        type="button"
                        aria-pressed={creatureMode}
                        onClick={() => setCreatureMode(true)}
                        className={[
                          "min-h-11 rounded-xl border-2 px-3 text-sm font-black transition active:scale-[0.98] sm:text-base",
                          creatureMode ? "border-[#FFB15D] bg-[#F0633C] text-white" : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                        ].join(" ")}
                      >
                        🐾 동물·사물 주인공 (직접 쓰기)
                      </button>
                      {creatureMode ? (
                        <div className="grid gap-1">
                          <input
                            value={creatureText}
                            onChange={(event) => setCreatureText(sanitizeTypingChoice(event.target.value))}
                            maxLength={15}
                            placeholder="예: 아기 고양이, 말하는 우산, 꼬마 구름"
                            className="min-h-12 w-full rounded-xl border border-[#73DFFF]/25 bg-[#151F41] px-4 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                          />
                          <p className="text-xs font-bold text-[#D4F5FF]/70">
                            {creatureBlocked ? "다른 표현으로 써 주세요." : "쓴 동물·사물이 주인공이 되어 그 모습과 특징대로 이야기가 펼쳐져요."}
                          </p>
                        </div>
                      ) : null}
                    </div>

                    {!creatureMode ? (
                    <div className="grid gap-2">
                      <p className="text-sm font-black text-[#FFE9B0]">나이대</p>
                      <div className={["grid gap-2", heroAgeOptions[gender].length === 4 ? "grid-cols-4" : "grid-cols-3"].join(" ")}>
                        {heroAgeOptions[gender].map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={heroAgeId === item.id}
                            onClick={() => setHeroAgeId(item.id)}
                            className={[
                              "flex min-h-12 flex-col items-center justify-center rounded-xl border-2 px-1 py-1 transition active:scale-[0.98]",
                              heroAgeId === item.id
                                ? "border-[#FFB15D] bg-[#F0633C] text-white"
                                : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                            ].join(" ")}
                          >
                            <span className="text-sm font-black leading-tight sm:text-base">{item.label}</span>
                            <span className="text-[11px] font-bold leading-tight opacity-80">{item.sub}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    ) : null}

                    <div className="grid gap-2">
                      <p className="text-sm font-black text-[#FFE9B0]">{gender === "robot" || creatureMode ? "몸 색" : "머리색"}</p>
                      <div className="grid grid-cols-6 gap-2">
                        {hairColors.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setHairColorId(item.id)}
                            aria-label={item.label}
                            title={item.label}
                            className={[
                              "flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl border-2 transition active:scale-[0.98]",
                              hairColorId === item.id ? "border-[#FFB15D] bg-[#2E2442]" : "border-[#73DFFF]/25 bg-[#151F41]"
                            ].join(" ")}
                          >
                            <span className="h-5 w-5 rounded-full border border-white/30" style={{ backgroundColor: item.swatch }} />
                            <span className="text-[11px] font-black text-[#D4F5FF]">{item.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-black text-[#FFE9B0]">특징</p>
                        <div role="tablist" aria-label="특징 입력 방식" className="flex rounded-xl border-2 border-[#73DFFF]/25 bg-[#151F41] p-1">
                          {([
                            { id: "pick", label: "골라서 선택" },
                            { id: "write", label: "직접 쓰기" }
                          ] as const).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              role="tab"
                              aria-selected={featureTab === tab.id}
                              onClick={() => setFeatureTab(tab.id)}
                              className={[
                                "min-h-9 rounded-lg px-3 text-sm font-black transition active:scale-[0.98]",
                                featureTab === tab.id ? "bg-[#F0633C] text-white" : "text-[#D4F5FF]"
                              ].join(" ")}
                            >
                              {tab.label}
                              {tab.id === "pick" && featureTab === "pick" && featureIds.length ? ` ${featureIds.length}` : ""}
                              {tab.id === "write" && featureTab === "write" && featureTextTrimmed ? " ✓" : ""}
                            </button>
                          ))}
                        </div>
                      </div>
                      {featureTab === "pick" ? (
                      <div className="grid grid-cols-3 gap-2">
                        {heroFeatures.map((item) => {
                          const active = featureIds.includes(item.id);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                setFeatureIds((current) =>
                                  current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id]
                                )
                              }
                              className={[
                                "min-h-11 rounded-xl border-2 text-sm font-black transition active:scale-[0.98]",
                                active ? "border-[#FFB15D] bg-[#2E2442] text-white" : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                              ].join(" ")}
                            >
                              {item.label}
                            </button>
                          );
                        })}
                        <p className="col-span-3 text-xs font-bold text-[#D4F5FF]/70">고른 특징만 그림에 반영돼요. 직접 쓴 글은 쓰지 않아요.</p>
                      </div>
                      ) : (
                        <div className="grid gap-1">
                          <textarea
                            value={featureText}
                            onChange={(event) => setFeatureText(sanitizeFeatureText(event.target.value))}
                            maxLength={maxFeatureTextLength}
                            rows={2}
                            placeholder="예: 분홍색 공주 드레스를 입고 반짝이는 왕관을 쓴"
                            className="w-full resize-none rounded-xl border border-[#73DFFF]/25 bg-[#151F41] px-4 py-3 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                          />
                          <p className="flex justify-between gap-2 text-xs font-bold text-[#D4F5FF]/70">
                            <span>
                              {featureTextBlocked
                                ? "다른 표현으로 써 주세요. 이 글은 그림에 넣지 않아요."
                                : "직접 쓴 모습만 그림에 반영돼요. 옷(공주 드레스, 우주복, 운동복 등)도 그대로 그려요."}
                            </span>
                            <span>
                              {featureText.length}/{maxFeatureTextLength}
                            </span>
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}

                {step === "trait" ? (
                  <div className="space-y-6">
                    <div>
                      <p className="text-base font-black text-[#7DFFD4]">2단계</p>
                      <h2 className="text-3xl font-black">{heroName.trim() || "주인공"}의 성격은?</h2>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      {traits.map((item) => (
                        <button key={item.id} type="button" onClick={() => setTrait(item)} className={choiceButtonClass(trait.id === item.id)}>
                          <span className="flex items-center justify-between gap-3 text-xl font-black">
                            {item.label}
                            {trait.id === item.id ? <CheckIcon className="h-6 w-6 text-[#1F8A74]" /> : null}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 p-3">
                      <p className="mb-2 text-sm font-black text-[#D4F5FF]">직접 입력</p>
                      <div className="grid grid-cols-[1fr_auto] gap-2">
                        <input
                          value={customTrait}
                          onChange={(event) => setCustomTrait(sanitizeTypingChoice(event.target.value))}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") applyCustomTrait();
                          }}
                          maxLength={24}
                          placeholder="예: 상상력이 풍부한"
                          className="min-h-12 rounded-xl border border-[#73DFFF]/25 bg-[#151F41] px-4 text-base font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                        />
                        <button
                          type="button"
                          onClick={applyCustomTrait}
                          className="min-h-12 rounded-xl border border-[#FFB15D] bg-[#F0633C] px-4 text-sm font-black text-white active:scale-[0.98]"
                        >
                          추가
                        </button>
                      </div>
                      {customError ? <p className="mt-2 text-sm font-black text-[#FFD073]">{customError}</p> : null}
                    </div>
                  </div>
                ) : null}

                {step === "place" ? (
                  <div className="flex h-full min-h-0 flex-col gap-3">
                    <div className="shrink-0">
                      <p className="text-base font-black text-[#7DFFD4]">3단계</p>
                      <h2 className="text-[clamp(24px,2.4vw,30px)] font-black leading-tight">이야기 배경을 골라요</h2>
                    </div>
                    <div className="grid min-h-0 auto-rows-max grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-4">
                      {visiblePlaces.map((item) => (
                        <button key={item.id} type="button" onClick={() => setPlace(item)} className={compactChoiceButtonClass(place.id === item.id)}>
                          <MiniPlaceArt place={item} />
                          <span className="text-sm font-black">{item.name}</span>
                        </button>
                      ))}
                    </div>
                    <div className="shrink-0 rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 p-2">
                      <p className="mb-1 text-xs font-black text-[#D4F5FF]">
                        장소 직접 쓰기 <span className="font-bold text-[#D4F5FF]/60">· 장소는 한 곳만 고를 수 있어요</span>
                      </p>
                      {place.id.startsWith("custom-place") ? (
                        <p className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-[#FFB15D] bg-[#2E2442] px-3 py-1.5 text-sm font-black text-white">
                          <span>✓ 내가 쓴 장소: {place.name}</span>
                          <button type="button" onClick={() => setPlace(defaultPlace)} className="text-xs font-black text-[#FFE9B0] underline">
                            지우기
                          </button>
                        </p>
                      ) : null}
                      <div className="grid grid-cols-[1fr_auto] gap-1.5">
                        <input
                          value={customPlace}
                          onChange={(event) => setCustomPlace(sanitizeTypingChoice(event.target.value))}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") applyCustomPlace();
                          }}
                          placeholder="예: 금산 하늘물빛정원, 우리 학교 운동장"
                          className="min-h-9 min-w-0 rounded-xl border border-[#73DFFF]/30 bg-[#151F41] px-3 text-sm font-bold text-white outline-none placeholder:text-[#D4F5FF]/40 focus:border-[#FFB15D]"
                        />
                        <button type="button" onClick={applyCustomPlace} className="min-h-9 rounded-xl bg-[#F0633C] px-3 text-xs font-black text-white">
                          이 장소로
                        </button>
                      </div>
                      {customError && step === "place" ? <p className="mt-1 text-xs font-black text-[#FFD073]">{customError}</p> : null}
                    </div>
                  </div>
                ) : null}

                {step === "events" ? (
                  <div className="space-y-3">
                    <div>
                      <p className="text-base font-black text-[#7DFFD4]">4단계</p>
                      <h2 className="text-3xl font-black">기승전결을 완성해요</h2>
                    </div>
                    <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                      {[
                        ["opening", "발단(기)", eventGroups.opening],
                        ["development", "전개(승)", eventGroups.development],
                        ["climax", "절정(전)", eventGroups.climax],
                        ["ending", "결말(결)", eventGroups.ending]
                      ].map(([key, title, list]) => (
                        <div key={key as string} className="rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 p-2">
                          <p className="mb-1 text-xs font-black text-[#D4F5FF]">{title as string}</p>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(list as Choice[]).map((item) => {
                              const eventKey = key as keyof StorySelection["events"];
                              const active = events[eventKey].id === item.id;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => updateEvent(eventKey, item)}
                                  className={[
                                    "min-h-8 rounded-xl border px-2.5 py-1 text-left text-[10px] font-black leading-snug transition active:scale-[0.98]",
                                    active ? "border-[#FFB15D] bg-[#2E2442] text-white" : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                                  ].join(" ")}
                                >
                                  {item.label}
                                </button>
                              );
                            })}
                            {/* 직접 써서 추가한 사건은 보기 목록에 없으므로 고른 상태로 따로 보여 준다 */}
                            {events[key as keyof StorySelection["events"]].id.startsWith("custom-") ? (
                              <div className="col-span-2 min-h-8 rounded-xl border border-[#FFB15D] bg-[#2E2442] px-2.5 py-1 text-left text-[10px] font-black leading-snug text-white">
                                ✏️ {events[key as keyof StorySelection["events"]].label}
                              </div>
                            ) : null}
                          </div>
                          <div className="mt-2 grid grid-cols-[1fr_auto] gap-1.5">
                            <input
                              value={customEvents[key as keyof StorySelection["events"]]}
                              onChange={(event) => {
                                const eventKey = key as keyof StorySelection["events"];
                                const value = sanitizeTypingChoice(event.target.value);
                                setCustomEvents((current) => ({ ...current, [eventKey]: value }));
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") applyCustomEvent(key as keyof StorySelection["events"]);
                              }}
                              maxLength={24}
                              placeholder={`${title as string} 직접 쓰기`}
                              className="min-h-8 rounded-xl border border-[#73DFFF]/25 bg-[#151F41] px-2.5 text-[10px] font-black text-white outline-none placeholder:text-[#D4F5FF]/45 focus:border-[#FFB15D]"
                            />
                            <button
                              type="button"
                              onClick={() => applyCustomEvent(key as keyof StorySelection["events"])}
                              className="min-h-8 rounded-xl border border-[#FFB15D] bg-[#F0633C] px-2.5 text-[10px] font-black text-white active:scale-[0.98]"
                            >
                              추가
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {customError ? <p className="text-sm font-black text-[#FFD073]">{customError}</p> : null}
                  </div>
                ) : null}

                {step === "loading" ? (
                  <div className="space-y-6 text-center">
                    <div className="mx-auto h-20 w-20 animate-spin rounded-full border-8 border-[#F2B33D]/30 border-t-[#1F8A74]" />
                    <h2 className="text-4xl font-black">동화를 짓는 중...</h2>
                    <p className="text-xl font-bold leading-8 text-[#D4F5FF]">
                      연결이 느려도 괜찮아요. 필요하면 내장 엔진이 바로 동화를 완성해요.
                    </p>
                  </div>
                ) : null}

                {step === "result" ? (
                  <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto pr-1">
                    <div>
                      <p className="text-sm font-black text-[#7DFFD4]">
                        {story.source === "ai" ? "AI가 새로 지은 동화" : "내장 엔진 동화"}
                      </p>
                      <h2 className="text-[clamp(24px,2.4vw,30px)] font-black leading-tight">{pdfMetadata.title}</h2>
                    </div>
                    <StoryTextPanel
                      story={story}
                      pageIndex={pageIndex}
                      imageReady={!currentPageImageLoading}
                      onPrev={() => setPageIndex((current) => Math.max(0, current - 1))}
                      onNext={() => setPageIndex((current) => Math.min(story.pages.length - 1, current + 1))}
                    />
                    {Object.keys(sceneImages).length || imageGenerationMode ? (
                      <p className="rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 px-3 py-1.5 text-xs font-black text-[#FFE9B0]">
                        그림 스타일: {artStyles.find((style) => style.id === artStyle)?.label}{" "}
                        <span className="font-bold text-[#D4F5FF]/60">· 그림을 만든 뒤에는 바꿀 수 없어요</span>
                      </p>
                    ) : (
                      <div className="rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 p-1.5">
                        <p className="mb-1 text-xs font-black text-[#FFE9B0]">
                          그림 스타일 <span className="font-bold text-[#D4F5FF]/70">· 그림을 만들기 전에 골라요</span>
                        </p>
                        <div className="grid grid-cols-4 gap-1 sm:grid-cols-7">
                          {artStyles.map((style) => {
                            const active = artStyle === style.id;
                            return (
                              <button
                                key={style.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setArtStyle(style.id)}
                                className={[
                                  "flex flex-col items-center gap-0.5 rounded-lg border p-0.5 text-[11px] font-black leading-tight transition active:scale-[0.98]",
                                  active ? "border-[#FFB15D] bg-[#F0633C] text-white" : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                                ].join(" ")}
                              >
                                <img src={`/images/styles/${style.id}.jpg`} alt="" className="h-9 w-full rounded-md object-cover" draggable={false} />
                                <span className="whitespace-nowrap">{style.short}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="grid grid-cols-1 gap-2 rounded-2xl border border-[#73DFFF]/20 bg-[#0B1029]/72 p-2 sm:grid-cols-2">
                      <SecondaryButton onClick={generateCoverImage} disabled={Boolean(imageGenerationMode) || Boolean(sceneImages[0])}>
                        <SparklesIcon className="h-5 w-5" /> {imageGenerationMode === "cover" ? "대표 그림 생성 중" : sceneImages[0] ? "대표 그림 완료" : "대표 그림 만들기"}
                      </SecondaryButton>
                      <SecondaryButton onClick={generatePrintableImages} disabled={Boolean(imageGenerationMode) || printableImagesReady}>
                        <PrinterIcon className="h-5 w-5" /> {imageGenerationMode === "print" ? "출력용 그림 생성 중" : printableImagesReady ? "출력용 그림 완료" : "출력용 그림 만들기"}
                      </SecondaryButton>
                      {imageGenerationMessage ? (
                        <p className="col-span-1 rounded-xl border border-[#FFD073]/35 bg-[#2E2442]/80 px-3 py-2 text-xs font-black text-[#FFE9B0] sm:col-span-2">
                          {imageGenerationMessage}
                        </p>
                      ) : null}
                    </div>
                    <div className="rounded-2xl border border-[#FFB15D]/30 bg-[#2E2442]/72 p-2">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="text-xs font-black text-[#FFE9B0]">
                          배경음악 <span className="font-bold text-[#D4F5FF]/70">· 영상 저장 시 자동으로 들어가요</span>
                        </p>
                        <button
                          type="button"
                          onClick={toggleStoryMusic}
                          className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border border-[#73DFFF]/45 bg-[#101A38]/72 px-3 text-xs font-black text-[#DDFBFF] active:scale-[0.98]"
                        >
                          <MusicalNoteIcon className="h-4 w-4" /> {musicState === "playing" ? "미리듣기 정지" : "미리듣기"}
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                        {musicGenres.map((genre) => {
                          const active = musicGenreId === genre.id;
                          return (
                            <button
                              key={genre.id}
                              type="button"
                              onClick={() => selectMusicGenre(genre.id)}
                              title={genre.description}
                              className={[
                                "min-h-8 rounded-xl border px-2 text-xs font-black transition active:scale-[0.98]",
                                active ? "border-[#FFB15D] bg-[#F0633C] text-white" : "border-[#73DFFF]/25 bg-[#151F41] text-[#D4F5FF]"
                              ].join(" ")}
                            >
                              {genre.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <SaveShareBar
                      story={story}
                      pageIndex={pageIndex}
                      onSavePdf={printStorybook}
                      pdfBusy={Boolean(imageGenerationMode) || videoPhase === "render"}
                    />
                  </div>
                ) : null}

                {step !== "loading" && step !== "result" ? (
                  <div className="mt-auto flex shrink-0 items-center justify-between gap-3 border-t border-[#73DFFF]/20 pt-3">
                    <SecondaryButton onClick={() => (currentStepIndex <= 0 ? reset() : move(-1))}>
                      <ArrowLeftIcon className="h-5 w-5" /> 이전
                    </SecondaryButton>
                    {step === "events" ? (
                      <PrimaryButton onClick={createStory}>
                        동화 만들기 <SparklesIcon className="h-6 w-6" />
                      </PrimaryButton>
                    ) : (
                      <PrimaryButton onClick={() => move(1)}>
                        다음 <ArrowRightIcon className="h-6 w-6" />
                      </PrimaryButton>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
            {step === "result" && showVideoTools ? (
              <div className="flex w-full flex-col gap-3 pb-1">
                {grade ? (
                  <div className="rounded-2xl border border-[#73DFFF]/25 bg-[#0B1029]/72 p-2.5">
                    <p className="mb-1.5 text-xs font-black text-[#7DFFD4]">
                      🎬 동화 영상 만들기
                    </p>
                    <p className="mb-2 text-[11px] font-bold text-[#D4F5FF]/80">
                      &ldquo;영상 미리보기&rdquo;로 재생해 보고 &ldquo;영상 다운로드&rdquo;로 저장하세요.
                      배경음악은 위에서 고른 <span className="text-[#FFE9B0]">{selectedMusicGenre.label}</span>이(가) 영상에 자동으로 들어가요 🎵
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      <SecondaryButton
                        onClick={() => makeStoryVideo(false)}
                        disabled={videoPhase === "render"}
                      >
                        <FilmIcon className="h-5 w-5" />{" "}
                        {videoPhase === "render" ? "만드는 중…" : "영상 미리보기"}
                      </SecondaryButton>
                      <SecondaryButton
                        onClick={() => {
                          if (storyVideoUrl) downloadBuiltVideo();
                          else void makeStoryVideo(true);
                        }}
                        disabled={videoPhase === "render"}
                      >
                        <ArrowDownTrayIcon className="h-5 w-5" />{" "}
                        {videoPhase === "render" ? "만드는 중…" : "영상 다운로드"}
                      </SecondaryButton>
                      <SecondaryButton
                        onClick={printStorybook}
                        disabled={Boolean(imageGenerationMode) || videoPhase === "render"}
                      >
                        <ArrowDownTrayIcon className="h-5 w-5" />{" "}
                        {imageGenerationMode === "print" ? "PDF 준비 중" : "PDF 저장"}
                      </SecondaryButton>
                    </div>
                    {storyVideoUrl ? (
                      <div className="mt-2 rounded-xl border border-[#73DFFF]/25 bg-[#0B1029]/72 p-2">
                        <video
                          src={storyVideoUrl}
                          controls
                          playsInline
                          className="w-full rounded-lg bg-black"
                        />
                      </div>
                    ) : null}
                    {videoMessage ? (
                      <p className="mt-2 rounded-xl border border-[#FFD073]/35 bg-[#2E2442]/80 px-3 py-2 text-xs font-black text-[#FFE9B0]">
                        {videoMessage}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <SecondaryButton
                    onClick={printStorybook}
                    disabled={Boolean(imageGenerationMode) || videoPhase === "render"}
                  >
                    <ArrowDownTrayIcon className="h-5 w-5" />{" "}
                    {imageGenerationMode === "print" ? "PDF 준비 중" : "그림책 PDF로 저장하기"}
                  </SecondaryButton>
                )}
              </div>
            ) : null}
          </div>
        )}
      </section>
    </main>
  );
}
