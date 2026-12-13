------------------------ MODULE BraidConcurrency ------------------------
(*
 * Braid Core Concurrency & Scheduling Formal Specification (TLA+)
 *
 * Models the three highest-risk state machines in Braid:
 *   1. ThreadExecutionLock     : Per-thread mutual exclusion & abort safety
 *   2. SubSessionMergeAtomicity: Parallel sub-session spawn & exactly-once merge
 *   3. RollingFiveHourRenewal  : 5h rolling quota renewal & active-window clamping
 *
 * Run with TLC:
 *   java -cp tla2tools.jar tlc2.TLC docs/formal/BraidConcurrency.tla \
 *     -config docs/formal/BraidConcurrency.cfg
 * Or run the built-in bounded BFS model checker:
 *   npm run verify:formal
 *)
EXTENDS Integers

CONSTANTS
  RunIds,          \* e.g. {1, 2}
  ActiveStartHour, \* e.g. 7  (07:00)
  ActiveEndHour,   \* e.g. 23 (23:00)
  StepHours        \* e.g. 5  (5-hour rolling renewal)

VARIABLES
  \* 1. Thread Execution Lock (server/services/runner.ts)
  threadState,      \* "idle" | "running" | "error"
  activeRunId,      \* 0 (none) \cup RunIds
  abortRegistered,  \* BOOLEAN

  \* 2. Sub-Session Merge Atomicity (server/services/runner.ts + handoff.ts)
  childState,       \* "none" | "idle" | "running" | "merged"
  handoffInjected,  \* 0 | 1

  \* 3. Rolling 5-Hour Renewal Scheduler (server/services/scheduler.ts)
  schedState,       \* "disabled" | "scheduled" | "due" | "running"
  inFlight,         \* BOOLEAN (SchedulerService.runningIds guard)
  nextRunHour       \* 0..23

vars == <<
  threadState, activeRunId, abortRegistered,
  childState, handoffInjected,
  schedState, inFlight, nextRunHour
>>

ClampToActiveWindow(h) ==
  IF h < ActiveStartHour \/ h >= ActiveEndHour
    THEN ActiveStartHour
    ELSE h

TypeOK ==
  /\ threadState \in {"idle", "running", "error"}
  /\ activeRunId \in ({0} \cup RunIds)
  /\ abortRegistered \in BOOLEAN
  /\ childState \in {"none", "idle", "running", "merged"}
  /\ handoffInjected \in {0, 1}
  /\ schedState \in {"disabled", "scheduled", "due", "running"}
  /\ inFlight \in BOOLEAN
  /\ nextRunHour \in 0..23

Init ==
  /\ threadState = "idle"
  /\ activeRunId = 0
  /\ abortRegistered = FALSE
  /\ childState = "none"
  /\ handoffInjected = 0
  /\ schedState = "scheduled"
  /\ inFlight = FALSE
  /\ nextRunHour = ActiveStartHour

\* ---- 1. Thread Execution Lock Actions ----

StartThreadRun(r) ==
  /\ threadState /= "running"
  /\ activeRunId = 0
  /\ threadState' = "running"
  /\ activeRunId' = r
  /\ abortRegistered' = TRUE
  /\ UNCHANGED <<childState, handoffInjected, schedState, inFlight, nextRunHour>>

CompleteThreadRun ==
  /\ threadState = "running"
  /\ activeRunId /= 0
  /\ threadState' = "idle"
  /\ activeRunId' = 0
  /\ abortRegistered' = FALSE
  /\ UNCHANGED <<childState, handoffInjected, schedState, inFlight, nextRunHour>>

FailThreadRun ==
  /\ threadState = "running"
  /\ activeRunId /= 0
  /\ threadState' = "error"
  /\ activeRunId' = 0
  /\ abortRegistered' = FALSE
  /\ UNCHANGED <<childState, handoffInjected, schedState, inFlight, nextRunHour>>

CancelThreadRun ==
  /\ threadState = "running"
  /\ abortRegistered = TRUE
  /\ threadState' = "idle"
  /\ activeRunId' = 0
  /\ abortRegistered' = FALSE
  /\ UNCHANGED <<childState, handoffInjected, schedState, inFlight, nextRunHour>>

ResetThreadError ==
  /\ threadState = "error"
  /\ activeRunId = 0
  /\ threadState' = "idle"
  /\ UNCHANGED <<activeRunId, abortRegistered, childState, handoffInjected, schedState, inFlight, nextRunHour>>

\* ---- 2. Sub-Session Lifecycle & Merge Actions ----

SpawnSubSession ==
  /\ childState = "none"
  /\ childState' = "idle"
  /\ handoffInjected' = 0
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, schedState, inFlight, nextRunHour>>

StartSubSession ==
  /\ childState = "idle"
  /\ childState' = "running"
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, handoffInjected, schedState, inFlight, nextRunHour>>

FinishSubSession ==
  /\ childState = "running"
  /\ childState' = "idle"
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, handoffInjected, schedState, inFlight, nextRunHour>>

MergeSubSessionToParent ==
  /\ childState = "idle"
  /\ threadState /= "running"
  /\ handoffInjected = 0
  /\ childState' = "merged"
  /\ handoffInjected' = 1
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, schedState, inFlight, nextRunHour>>

ResetMergedSubSession ==
  /\ childState = "merged"
  /\ childState' = "none"
  /\ handoffInjected' = 0
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, schedState, inFlight, nextRunHour>>

\* ---- 3. Rolling 5-Hour Quota Renewal Scheduler Actions ----

DisableSchedule ==
  /\ schedState = "scheduled"
  /\ inFlight = FALSE
  /\ schedState' = "disabled"
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, childState, handoffInjected, inFlight, nextRunHour>>

EnableSchedule ==
  /\ schedState = "disabled"
  /\ schedState' = "scheduled"
  /\ nextRunHour' = ClampToActiveWindow(nextRunHour)
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, childState, handoffInjected, inFlight>>

TickScheduleDue ==
  /\ schedState = "scheduled"
  /\ inFlight = FALSE
  /\ schedState' = "due"
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, childState, handoffInjected, inFlight, nextRunHour>>

DispatchScheduleRun ==
  /\ schedState = "due"
  /\ inFlight = FALSE
  /\ schedState' = "running"
  /\ inFlight' = TRUE
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, childState, handoffInjected, nextRunHour>>

CompleteScheduleAndRoll ==
  /\ schedState = "running"
  /\ inFlight = TRUE
  /\ schedState' = "scheduled"
  /\ inFlight' = FALSE
  /\ nextRunHour' = ClampToActiveWindow((nextRunHour + StepHours) % 24)
  /\ UNCHANGED <<threadState, activeRunId, abortRegistered, childState, handoffInjected>>

Next ==
  \/ \E r \in RunIds : StartThreadRun(r)
  \/ CompleteThreadRun
  \/ FailThreadRun
  \/ CancelThreadRun
  \/ ResetThreadError
  \/ SpawnSubSession
  \/ StartSubSession
  \/ FinishSubSession
  \/ MergeSubSessionToParent
  \/ ResetMergedSubSession
  \/ DisableSchedule
  \/ EnableSchedule
  \/ TickScheduleDue
  \/ DispatchScheduleRun
  \/ CompleteScheduleAndRoll

Spec == Init /\ [][Next]_vars

\* ---- Safety Invariants ----

ThreadMutualExclusion ==
  (threadState = "running") <=> (activeRunId /= 0 /\ abortRegistered = TRUE)

NoOrphanThreadLock ==
  (threadState /= "running") => (activeRunId = 0 /\ abortRegistered = FALSE)

MergeExactlyOnceAndSafe ==
  /\ (handoffInjected = 1 => childState = "merged")
  /\ ~(childState = "running" /\ handoffInjected = 1)

SingleInFlightScheduleGuard ==
  (schedState = "running") <=> (inFlight = TRUE)

ActiveWindowClampingInvariant ==
  (schedState /= "disabled") =>
    (nextRunHour >= ActiveStartHour /\ nextRunHour < ActiveEndHour)

AllInvariants ==
  /\ TypeOK
  /\ ThreadMutualExclusion
  /\ NoOrphanThreadLock
  /\ MergeExactlyOnceAndSafe
  /\ SingleInFlightScheduleGuard
  /\ ActiveWindowClampingInvariant

=============================================================================
