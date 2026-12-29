import { PeopleGate } from "@/components/community/people-gate";
import { CommunityPeopleScreen } from "@/components/community/people-screen";

export default function CommunityPeopleRoute() {
  return (
    <PeopleGate title="Followers">
      <CommunityPeopleScreen />
    </PeopleGate>
  );
}
