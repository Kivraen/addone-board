import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { CommunityScreen } from "@/components/community/community-ui";
import { LegalBodyCopy, LegalBullet, LegalCard, LegalSectionTitle } from "@/components/app/legal-page";
import { theme } from "@/constants/theme";

type Licenses = typeof import("@/assets/licenses.json");

function SmallCopy({ children }: { children: string }) {
  return (
    <Text selectable style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 20.02 }}>
      {children}
    </Text>
  );
}

/** The text comes from tools/licenses/build.mjs and is loaded only here. */
export default function LicensesRoute() {
  const [licenses, setLicenses] = useState<Licenses | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let open = true;
    import("@/assets/licenses.json").then(
      (file) => open && setLicenses(((file as { default?: Licenses }).default ?? file) as Licenses),
      () => open && setFailed(true),
    );
    return () => {
      open = false;
    };
  }, []);

  return (
    <CommunityScreen fallbackHref="/settings" title="Licenses">
      <View style={{ gap: 32 }}>
        <LegalBodyCopy>
          {failed ? "The list couldn’t load. Check your connection and open this page again." : "AddOne uses these free fonts and programs. Thanks to everyone who made them."}
        </LegalBodyCopy>
        {licenses?.groups.map((group) => (
          <LegalCard key={group.packages[0]}>
            <LegalSectionTitle>{group.license}</LegalSectionTitle>
            {group.packages.map((line) => <LegalBullet key={line}>{line}</LegalBullet>)}
            <SmallCopy>{group.text}</SmallCopy>
          </LegalCard>
        ))}
        {licenses ? (
          <LegalCard>
            <LegalSectionTitle>Also in the iPhone app</LegalSectionTitle>
            {licenses.native.map((item) => <LegalBullet key={item.name}>{`${item.name}: ${item.license}, ${item.url}`}</LegalBullet>)}
          </LegalCard>
        ) : null}
      </View>
    </CommunityScreen>
  );
}
