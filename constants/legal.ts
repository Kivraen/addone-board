// What each account accepts. A newer date here asks everybody once, in the app and in the browser; that is the
// owner's decision (2027-01-02: yes, for the own-risk part). When only the text changes, change the label.
// App 2.0.1 and older ask again whenever the accepted version isn't exactly theirs, so someone who uses such an
// app beside a newer one is asked at every switch. From app 2.1.0 on a newer accepted version counts too.
export const ADDONE_TERMS_VERSION = "2027-01-02";
export const ADDONE_PRIVACY_VERSION = "2026-12-31";
export const ADDONE_LEGAL_LAST_UPDATED_LABEL = "January 2, 2027";
export const ADDONE_PRIVACY_LAST_UPDATED_LABEL = "December 31, 2026";
