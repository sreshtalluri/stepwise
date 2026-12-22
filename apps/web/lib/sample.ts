import type { Detail, PracticeStep } from "./practicePlan";

/** The open lesson comes with choreography notes, like an instructor's cuts.
 * They describe this particular film, so a change to the learner's counting
 * does not move them. Uploaded clips always use the analysis in practicePlan. */
const pairs = [
  ["Step out and reach", "Reach up on a diagonal", "Tap in and fold an arm"],
  ["Reach the other way", "Step out the other way", "Bring the free foot in"],
  ["Punch across", "Reach across your chest", "Tap in and pull back"],
  ["Change sides", "Punch the other way", "Tap in and pull back"],
  ["Open and lift", "Step wide and open both arms", "Lift one knee and pull in"],
  ["Lift the other knee", "Plant wide and open up", "Raise the other knee"],
  ["Bounce and tap", "Bend both knees, fists up", "Tap one heel forward"],
  ["Repeat the heel tap", "Set the foot down wide", "Tap the other heel"],
  ["Reach and close", "Reach up and out", "Close with a light tap"],
  ["Switch and close", "Switch sides and reach", "Tap in and fold an arm"],
  ["Big reach, knee up", "Reach up and sideways", "Pull in and lift one knee"],
  ["Finish on a lift", "Open the other way", "Lift the other knee"],
] as const;
const phrases = ["Diagonal reaches", "Punch and pull", "Knee lifts", "Heel taps", "Reaches again", "Reach and lift"];

export function sampleSteps(detail: Detail, endS: number): PracticeStep[] {
  const length = detail === "phrase" ? 4 : detail === "move" ? 2 : 1;
  return Array.from({length: 24/length}, (_,i) => {
    const beat = i*length;
    const [pair,a,b] = pairs[Math.floor(beat/2)];
    return {
      start: beat * .6,
      end: Math.min(endS,(beat+length)*.6),
      focus: "body",
      title: length === 4 ? phrases[i] : length === 2 ? pair : beat%2 ? b : a,
      moment: (beat + (length === 2 ? 1 : 0)) * .6,
      cue: length === 2 ? a + ". " + b + "." : undefined,
    };
  });
}
