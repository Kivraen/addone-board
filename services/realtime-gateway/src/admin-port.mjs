import {
  createBrokerLoginFilter,
  fetchQueuedCommandEnvelope,
  listQueuedCommandPage,
  listQueuedCommandsFlat,
} from "./command-queue-queries.mjs";

// The narrow surface the gateway module needs from Supabase. Tests pass an
// in-memory object with the same functions. A timed-out handler aborts its
// request through the signal (PostgrestBuilder.abortSignal).
//
// The command queries leave out boards without a broker login. After the
// first schema or permission error on that filter they use the unfiltered
// queries for the rest of the process (see command-queue-queries);
// brokerLoginFilterState() reports "ok" or "fallback" for /health.
export function createGatewayAdminPort(supabase, { log = () => {}, captureException = () => {} } = {}) {
  const brokerLoginFilter = createBrokerLoginFilter({ captureException, log });

  return {
    rpc: (name, params, { signal } = {}) => {
      const request = supabase.rpc(name, params);
      return signal ? request.abortSignal(signal) : request;
    },
    fetchQueuedCommandEnvelope: (commandId, options = {}) =>
      fetchQueuedCommandEnvelope(supabase, commandId, { ...options, brokerLoginFilter }),
    listQueuedCommandPage: (options = {}) => listQueuedCommandPage(supabase, { ...options, brokerLoginFilter }),
    listQueuedCommandsFlat: (options = {}) => listQueuedCommandsFlat(supabase, { ...options, brokerLoginFilter }),
    brokerLoginFilterState: () => brokerLoginFilter.state,
  };
}
