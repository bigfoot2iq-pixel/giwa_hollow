"use client";

import { useCallback, useState, type ReactNode } from "react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { zeroAddress, type Address } from "viem";
import { toast } from "sonner";
import {
  ArtField, DetailsFields, Heading, PaymentSelect, ScheduleFields, TextField,
  detailsOf, emptySchedule, nowSeconds, type ArtValue, type Details,
} from "@/components/admin/LaunchpadCollectionFields";
import { OwnerContract } from "@/components/admin/LaunchpadCollectionManage";
import type { AdminRequest } from "@/components/admin/useLaunchpadAdmin";
import { EmptyState, FormError, Skeleton } from "@/components/marketplace/ui";
import Link from "@/components/ui/link";
import { useSignedAuth, type SignedAuthKind } from "@/lib/hooks/useSignedAuth";
import { parseWalletList } from "@/lib/launchpad/allowlist";
import { creatorUpdatesKey, useCreatorUpdates } from "@/lib/launchpad/creator-updates";
import { metadataBaseUri } from "@/lib/launchpad/drops";
import { DEFAULT_FEE } from "@/lib/launchpad/fee";
import { PAYMENT_DECIMALS, paymentSymbol } from "@/lib/launchpad/hooks";
import { buildSchedule, type ScheduleForm } from "@/lib/launchpad/schedule";
import {
  CREATOR_SESSION_MS, MAX_SUBMITTED_WALLETS, REVIEW_HOURS,
  creatorSignInMessage, earliestStart, liveTimeError, openSchedule, storeSchedule,
  type Submission, type SubmissionForm, type SubmissionStatus,
} from "@/lib/launchpad/submissions";
import { marketErrorMessage } from "@/lib/marketplace/errors";
import { shortAddress } from "@/lib/marketplace/format";
import { slugify } from "@/lib/marketplace/metadata";

const CREATOR: SignedAuthKind = {
  scope: "launchpad-creator",
  // Renewed a little before the server stops accepting it.
  ttlMs: CREATOR_SESSION_MS - 2 * 60_000,
  message: creatorSignInMessage,
};

type OwnSubmission = Submission & {
  /** Its page under /launchpad, once launched. */
  page: { slug: string; contract_address: Address } | null;
};

function useCreatorRequest() {
  const { wallet, getAuth } = useSignedAuth(CREATOR);
  const request = useCallback(async <T,>(path = "", init?: { method: string; body?: unknown }): Promise<T> => {
    const auth = await getAuth();
    const response = await fetch(`/api/launchpad/submissions${path}`, {
      method: init?.method,
      headers: {
        "Content-Type": "application/json",
        "x-creator-wallet": auth.wallet,
        "x-creator-signature": auth.signature,
        "x-creator-timestamp": auth.timestamp,
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || "The request failed. Please try again.");
    return body as T;
  }, [getAuth]);
  return { wallet, request };
}

/** The latest news in one line, shown before the creator signs in. */
const UPDATE_TEXT: Partial<Record<SubmissionStatus, string>> = {
  changes: "We sent feedback on your collection",
  launched: "Your collection is launched",
  invited: "You can submit your collection",
};
const updateText = (updates: SubmissionStatus[]) =>
  (["changes", "launched", "invited"] as const).filter((status) => updates.includes(status)).map((status) => UPDATE_TEXT[status])[0];

const queryKeyFor = (wallet: string | undefined) => ["launchpad", "own-submissions", wallet];

/** /create/collection: sign in with the wallet that has access, then fill in the collection. */
export function CreatorCollections() {
  const { wallet, request } = useCreatorRequest();
  const { openConnectModal } = useConnectModal();
  const queryClient = useQueryClient();
  const news = updateText(useCreatorUpdates());
  // The wallet that chose to sign in: switching to another one asks again.
  const [signedIn, setSignedIn] = useState<string>();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: queryKeyFor(wallet),
    enabled: Boolean(wallet) && signedIn === wallet,
    queryFn: async () => {
      const { submissions } = await request<{ submissions: OwnSubmission[] }>();
      // The server has marked them as seen: clear the badge right away.
      await queryClient.cancelQueries({ queryKey: creatorUpdatesKey(wallet) });
      queryClient.setQueryData<SubmissionStatus[]>(creatorUpdatesKey(wallet), []);
      return submissions;
    },
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  let content: ReactNode;
  if (!wallet) {
    content = (
      <EmptyState
        title="Connect your creator wallet"
        body="Use the wallet you gave us for your collection."
        action={<button type="button" onClick={() => openConnectModal?.()} className="btn-iris h-11 px-5 text-[11px]">Connect wallet</button>}
      />
    );
  } else if (data?.length) {
    content = data.map((entry) => <SubmissionCard key={`${entry.id}-${entry.status}`} submission={entry} />);
  } else if (data) {
    content = (
      <EmptyState
        title="This wallet does not have access"
        body={`${shortAddress(wallet as Address)} is not on our list yet. Connect the wallet you gave us, or send us a request first.`}
        action={<Link href="/create" className="btn-ink h-11 px-5 text-[11px]">Request a launch</Link>}
      />
    );
  } else if (isFetching) {
    content = <Skeleton className="h-96 rounded-[26px]" />;
  } else {
    content = (
      <EmptyState
        title={news ?? "Sign in to continue"}
        body={error ? marketErrorMessage(error) : `${news ? "Sign in to see it. " : ""}Your wallet asks you to sign a message. It is free and sends no transaction.`}
        action={
          <button
            type="button"
            onClick={() => (signedIn === wallet ? void refetch() : setSignedIn(wallet))}
            className="btn-iris h-11 px-5 text-[11px]"
          >
            Sign in as {shortAddress(wallet as Address)}
          </button>
        }
      />
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header>
        <p className="eyebrow">Launchpad</p>
        <h1 className="display mt-4 text-[clamp(2rem,5vw,3.2rem)] text-ink">Your collection</h1>
        {!data?.length || data.some((entry) => entry.status !== "launched") ? (
          <p className="mt-3 max-w-xl text-[13px] leading-6 text-ink-soft">
            Fill in the details and pick when minting starts. We review it within {REVIEW_HOURS} hours, then deploy it for you. This wallet owns the contract and receives the mint earnings, minus the platform fee: {DEFAULT_FEE.percent}% of each paid mint, unless we agreed on less.
          </p>
        ) : (
          <p className="mt-3 max-w-xl text-[13px] leading-6 text-ink-soft">Withdraw your earnings and manage the mint.</p>
        )}
      </header>
      {data && news && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-[26px] border border-danger/25 bg-danger/[0.07] px-6 py-4">
          <p className="text-[13px] font-semibold text-danger-ink">{news}.</p>
          <button type="button" disabled={isFetching} onClick={() => void refetch()} className="btn-soft h-10 px-4 text-[11px]">
            {isFetching && <Loader2 className="size-3.5 animate-spin" />} Show it
          </button>
        </div>
      )}
      {content}
    </div>
  );
}

const when = (iso: string) => format(new Date(iso), "EEEE, MMMM d 'at' p");

function SubmissionCard({ submission }: { submission: OwnSubmission }) {
  if (submission.status === "invited" || submission.status === "changes") return <CreatorForm submission={submission} />;

  if (submission.status === "launched") return <LaunchedCollection submission={submission} />;
  return (
    <section className="ui-container rounded-[26px] p-6">
      <p className="text-[11.5px] font-semibold text-iris-deep">In review</p>
      <h2 className="mt-1 font-header text-[24px] font-extrabold tracking-[-0.04em] text-ink">{submission.name}</h2>
      <p className="mt-2 text-[13px] leading-6 text-ink-soft">
        {submission.live_at
          ? `We have your collection and are reviewing it. Once we approve it, minting opens by itself on ${when(submission.live_at)}.`
          : "We have your collection and are reviewing it. Once we approve it, it is listed as Upcoming until you set a mint time."}
      </p>
    </section>
  );
}

/** The creator owns the contract, so they run the mint and collect its earnings here. */
function LaunchedCollection({ submission }: { submission: OwnSubmission }) {
  const { request } = useCreatorRequest();
  const listRequest: AdminRequest = useCallback((path, init) => request(`/${submission.id}/${path}`, init), [request, submission.id]);
  const { page } = submission;
  return (
    <div className="space-y-6">
      <section className="ui-container flex flex-wrap items-center justify-between gap-4 rounded-[26px] p-6">
        <div>
          <p className="text-[11.5px] font-semibold text-iris-deep">Launched</p>
          <h2 className="mt-1 font-header text-[24px] font-extrabold tracking-[-0.04em] text-ink">{submission.name}</h2>
        </div>
        {page && <Link href={`/launchpad/${page.slug}`} className="btn-iris h-11 px-5 text-[11px]">View your page</Link>}
      </section>
      {page && <OwnerContract address={page.contract_address} request={listRequest} />}
    </div>
  );
}

/** A new form starts with a public phase, which most collections have. */
function startingSchedule(form: SubmissionForm | null): ScheduleForm {
  const empty = emptySchedule();
  if (form) return openSchedule(form.schedule, empty);
  return { ...empty, phases: { ...empty.phases, 2: { ...empty.phases[2], enabled: true } } };
}

function CreatorForm({ submission }: { submission: OwnSubmission }) {
  const { wallet, request } = useCreatorRequest();
  const queryClient = useQueryClient();
  const { form } = submission;
  const [details, setDetails] = useState<Details>(() => detailsOf(form?.details));
  const [slugEdited, setSlugEdited] = useState(Boolean(form));
  const [supply, setSupply] = useState(form?.supply ?? "");
  const [payment, setPayment] = useState<Address>(form?.payment ?? zeroAddress);
  const [art, setArt] = useState<ArtValue>(form?.art ?? { folder: "", suffix: ".json" });
  const [schedule, setSchedule] = useState(() => startingSchedule(form));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    if (!/^[1-9]\d{0,8}$/.test(supply.trim())) return setError("Enter how many NFTs the collection has.");
    if (!metadataBaseUri(art.folder)) return setError("Enter the IPFS folder that holds the metadata files.");
    const stored = storeSchedule(schedule);
    const now = nowSeconds();
    const timeError = liveTimeError(stored, now);
    if (timeError) return setError(timeError);
    const built = buildSchedule(schedule, PAYMENT_DECIMALS, now);
    if ("error" in built) return setError(built.error);
    if (built.allowlists.reduce((sum, list) => sum + list.proofs.length, 0) > MAX_SUBMITTED_WALLETS) {
      return setError(`The wallet lists can hold up to ${MAX_SUBMITTED_WALLETS.toLocaleString("en-US")} wallets together.`);
    }
    // Repeated wallets and spacing would only take up room.
    for (const kind of [0, 1] as const) {
      stored.phases[kind].wallets = parseWalletList(stored.phases[kind].wallets).wallets.join("\n");
    }

    setSending(true);
    try {
      const body: SubmissionForm = { details, supply: supply.trim(), payment, art, schedule: stored };
      const sent = await request<{ submission: OwnSubmission }>(`/${submission.id}`, { method: "PUT", body });
      toast.success("Sent for review.");
      queryClient.setQueryData<OwnSubmission[]>(queryKeyFor(wallet), (current) =>
        current?.map((entry) => (entry.id === submission.id ? sent.submission : entry)),
      );
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (sendError) {
      setError(marketErrorMessage(sendError));
      setSending(false);
    }
  }

  return (
    <div className="space-y-6">
      {submission.status === "changes" && submission.admin_note && (
        <section className="rounded-[26px] border border-warning/30 bg-warning/[0.07] p-6">
          <h2 className="text-[13px] font-semibold text-warning-ink">Please change this and send it again</h2>
          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-6 text-ink">{submission.admin_note}</p>
        </section>
      )}

      <section className="ui-container rounded-[26px] p-6">
        <Heading>Details</Heading>
        <DetailsFields
          value={details}
          onChange={(change) => {
            if (change.slug !== undefined) setSlugEdited(true);
            setDetails((current) => ({
              ...current,
              ...change,
              ...(change.name !== undefined && !slugEdited ? { slug: slugify(change.name) } : {}),
            }));
          }}
        />
      </section>

      <section className="ui-container rounded-[26px] p-6">
        <Heading>Supply and art</Heading>
        <div className="grid gap-4 md:grid-cols-2">
          <TextField label="Supply" inputMode="numeric" value={supply} onChange={setSupply} />
          <PaymentSelect value={payment} onChange={setPayment} />
        </div>
        <div className="mt-4"><ArtField value={art} onChange={setArt} /></div>
      </section>

      <section className="ui-container rounded-[26px] p-6">
        <Heading
          hint={`Your collection goes live by itself when the first phase starts, ${REVIEW_HOURS} hours from now at the earliest so we can review it. No date yet? Turn every phase off and it stays Upcoming.`}
        >
          Mint schedule
        </Heading>
        <ScheduleFields
          form={schedule}
          onChange={setSchedule}
          symbol={paymentSymbol(payment)}
          minStart={new Date(earliestStart(nowSeconds()) * 1000)}
        />
        <p className="mt-3 text-[11px] text-ink-mute">
          Times are in your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).
        </p>
      </section>

      <div className="space-y-3">
        <FormError message={error} />
        <button type="button" disabled={sending || !details.name || !details.symbol} onClick={() => void submit()} className="btn-iris px-6 text-[12px]">
          {sending && <Loader2 className="size-4 animate-spin" />}
          {sending ? "Sending…" : "Send for review"}
        </button>
        <p className="text-[11px] text-ink-mute">You cannot edit it while we review. If something needs to change, we send it back to you.</p>
      </div>
    </div>
  );
}
