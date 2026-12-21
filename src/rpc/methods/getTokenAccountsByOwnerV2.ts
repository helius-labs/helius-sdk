import type {
  GetTokenAccountsByOwnerV2Config,
  GetTokenAccountsByOwnerV2ContextResponse,
  GetTokenAccountsByOwnerV2DirectResponse,
  GetTokenAccountsByOwnerV2Filter,
  GetTokenAccountsByOwnerV2Request,
  GetTokenAccountsByOwnerV2Response,
} from "../../types/index.js";
import type { RpcCaller } from "../caller.js";

export type GetTokenAccountsByOwnerV2Fn = {
  (
    params: [
      string,
      GetTokenAccountsByOwnerV2Filter | undefined,
      GetTokenAccountsByOwnerV2Config & { withContext: true },
    ]
  ): Promise<GetTokenAccountsByOwnerV2ContextResponse>;
  (
    params: [
      string,
      GetTokenAccountsByOwnerV2Filter?,
      (GetTokenAccountsByOwnerV2Config & { withContext?: false })?,
    ]
  ): Promise<GetTokenAccountsByOwnerV2DirectResponse>;
  (
    params: GetTokenAccountsByOwnerV2Request
  ): Promise<GetTokenAccountsByOwnerV2Response>;
};

// The RPC can wrap the page in `context` even when `withContext` is not set,
// so a call without it would get `value.accounts` instead of the documented array
const toDirectResponse = (
  res: GetTokenAccountsByOwnerV2Response
): GetTokenAccountsByOwnerV2DirectResponse =>
  "context" in res
    ? { value: res.value.accounts, paginationKey: res.value.paginationKey }
    : res;

export const makeGetTokenAccountsByOwnerV2 = (
  call: RpcCaller
): GetTokenAccountsByOwnerV2Fn =>
  (async (params: GetTokenAccountsByOwnerV2Request) => {
    const res = await call<
      GetTokenAccountsByOwnerV2Request,
      GetTokenAccountsByOwnerV2Response
    >("getTokenAccountsByOwnerV2", params);
    return params[2]?.withContext === true ? res : toDirectResponse(res);
  }) as GetTokenAccountsByOwnerV2Fn;
