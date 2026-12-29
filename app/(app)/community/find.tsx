import { FindPeopleScreen } from "@/components/community/find-people-screen";
import { PeopleGate } from "@/components/community/people-gate";

export default function FindPeopleRoute() {
  return (
    <PeopleGate title="Find people">
      <FindPeopleScreen />
    </PeopleGate>
  );
}
