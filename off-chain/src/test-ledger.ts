import {
  type Asset,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet,
  type Protocol,
  resolveTxHash,
  type UTxO,
} from "@meshsdk/core";
import { deserializeTx, getTransactionOutputs, RedeemerTag, RewardAccount } from "@meshsdk/core-cst";

/** The part of a decoded transaction output this ledger reads. */
interface DecodedInput {
  transactionId: () => string;
  index: () => bigint | number;
}

interface DecodedTx {
  body: () => { withdrawals: () => Map<string, bigint> | undefined };
  witnessSet: () => {
    redeemers: () =>
      | { values: () => { tag: () => RedeemerTag; index: () => bigint; data: () => { hash: () => string; toCbor: () => string } }[] }
      | undefined;
  };
}

interface DecodedOutput {
  toCbor: () => string;
  amount: () => { coin: () => bigint };
}

import type { Provider } from "./blueprint.js";

const SYSTEM_START = Math.floor(Date.now() / 1000) * 1000 - 1_000_000_000;

interface Submitted {
  hash: string;
  size: number;
}

/**
 * An in-memory chain for the transaction builders: it holds UTxOs, checks that inputs exist, that
 * every output meets its min-UTxO and that the transaction fits the size limit. It does not re-run scripts on submit: Mesh evaluates them when the transaction is built.
 */
export class TestLedger {
  submitted: Submitted[] = [];
  readonly protocol: Protocol = DEFAULT_PROTOCOL_PARAMETERS;
  private utxos = new Map<string, UTxO>();
  private txs = new Map<string, { time: number; spent: UTxO[]; redeemers: { scriptHash: string; dataHash: string }[] }>();
  private redeemerData = new Map<string, string>();
  private counter = 0;

  add(address: string, amount: Asset[]): UTxO {
    this.counter += 1;
    const utxo: UTxO = {
      input: { txHash: this.counter.toString(16).padStart(64, "0"), outputIndex: 0 },
      output: { address, amount },
    };
    this.utxos.set(`${utxo.input.txHash}#0`, utxo);
    return utxo;
  }

  /** An independent copy of this ledger's state. Its entries are never mutated, so the maps are copied and the entries shared. */
  fork(): TestLedger {
    const copy = new TestLedger();
    copy.submitted = [...this.submitted];
    copy.utxos = new Map(this.utxos);
    copy.txs = new Map(this.txs);
    copy.redeemerData = new Map(this.redeemerData);
    copy.counter = this.counter;
    return copy;
  }

  /** A wallet on this ledger, built with the same Mesh copy the library uses. Given the words of a wallet from another ledger it is the same wallet here. */
  async newWallet(words: string[] = MeshWallet.brew() as string[]): Promise<MeshWallet> {
    const provider = this.asProvider();
    const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
    await wallet.init();
    return wallet;
  }

  asProvider(): Provider {
    return this as unknown as Provider;
  }

  fetchAddressUTxOs(address: string, asset?: string): Promise<UTxO[]> {
    return Promise.resolve(
      [...this.utxos.values()].filter(
        (u) => u.output.address === address && (asset === undefined || u.output.amount.some((a) => a.unit === asset)),
      ),
    );
  }

  fetchUTxOs(hash: string, index?: number): Promise<UTxO[]> {
    return Promise.resolve(
      [...this.utxos.values()].filter(
        (u) => u.input.txHash === hash && (index === undefined || u.input.outputIndex === index),
      ),
    );
  }

  fetchCostModels(): Promise<number[][]> {
    return Promise.resolve([DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST]);
  }

  fetchProtocolParameters(): Promise<Protocol> {
    return Promise.resolve(this.protocol);
  }

  fetchAccountInfo(): Promise<{ active: boolean; balance: string; rewards: string; withdrawals: string }> {
    return Promise.resolve({ active: true, balance: "0", rewards: "0", withdrawals: "0" });
  }

  fetchTxInfo(hash: string): Promise<{ hash: string }> {
    return Promise.resolve({ hash });
  }

  get(url: string): Promise<Record<string, unknown>> {
    if (url.includes("genesis")) return Promise.resolve({ slot_length: 1, epoch_length: 432_000, network_magic: 42 });
    if (url.includes("blocks/latest")) {
      const slot = Math.floor((Date.now() - SYSTEM_START) / 1000);
      return Promise.resolve({ slot, time: SYSTEM_START / 1000 + slot, epoch: 0 });
    }
    const tx = /^txs\/([0-9a-f]{64})(\/utxos)?$/.exec(url);
    const known = tx?.[1] === undefined ? undefined : this.txs.get(tx[1]);
    if (tx?.[1] !== undefined && known) {
      if (tx[2] === undefined) return Promise.resolve({ hash: tx[1], block_time: known.time });
      return Promise.resolve({
        hash: tx[1],
        inputs: known.spent.map((u) => ({ tx_hash: u.input.txHash, output_index: u.input.outputIndex, amount: u.output.amount })),
        outputs: [],
      });
    }
    const listed = /^txs\/([0-9a-f]{64})\/redeemers$/.exec(url);
    const tracked = listed?.[1] === undefined ? undefined : this.txs.get(listed[1]);
    if (tracked)
      return Promise.resolve(
        tracked.redeemers.map((r) => ({ purpose: "reward", script_hash: r.scriptHash, redeemer_data_hash: r.dataHash })) as unknown as Record<string, unknown>,
      );
    const datum = /^scripts\/datum\/([0-9a-f]{64})\/cbor$/.exec(url);
    const cbor = datum?.[1] === undefined ? undefined : this.redeemerData.get(datum[1]);
    if (cbor !== undefined) return Promise.resolve({ cbor });
    return Promise.reject(new Error(`no route ${url}`));
  }

  /** The withdrawal redeemers of a transaction, as an indexer lists them: the script hash and the hash of the data, which is served under `scripts/datum`. */
  private rewardRedeemers(tx: DecodedTx): { scriptHash: string; dataHash: string }[] {
    const withdrawals = [...(tx.body().withdrawals()?.keys() ?? [])].map((a) => RewardAccount.toHash(a as unknown as Parameters<typeof RewardAccount.toHash>[0]) as string).sort();
    return [...(tx.witnessSet().redeemers()?.values() ?? [])]
      .filter((r) => r.tag() === RedeemerTag.Reward)
      .flatMap((r) => {
        const scriptHash = withdrawals[Number(r.index())];
        if (scriptHash === undefined) return [];
        const dataHash = r.data().hash();
        this.redeemerData.set(dataHash, r.data().toCbor());
        return [{ scriptHash, dataHash }];
      });
  }

  submitTx(cbor: string): Promise<string> {
    const hash = resolveTxHash(cbor);
    const size = cbor.length / 2;
    if (size > this.protocol.maxTxSize) throw new Error(`ledger: transaction of ${size.toString()} bytes exceeds ${this.protocol.maxTxSize.toString()}`);
    const decoded = deserializeTx(cbor);
    const body = (
      decoded as unknown as {
        body: () => { inputs: () => { values: () => DecodedInput[] }; outputs: () => DecodedOutput[] };
      }
    ).body();
    const spent = body.inputs().values().map((i) => `${i.transactionId()}#${i.index().toString()}`);
    for (const key of spent) {
      if (!this.utxos.has(key)) throw new Error(`ledger: unknown input ${key}`);
    }
    body.outputs().forEach((out, index) => {
      const min = BigInt((160 + out.toCbor().length / 2) * this.protocol.coinsPerUtxoSize);
      if (out.amount().coin() < min) {
        throw new Error(`ledger: BabbageOutputTooSmallUTxO output ${index.toString()} holds ${out.amount().coin().toString()} of ${min.toString()}`);
      }
    });
    const outputs = getTransactionOutputs(cbor);
    const spentUtxos = spent.flatMap((key) => this.utxos.get(key) ?? []);
    this.txs.set(hash, { time: Math.floor(Date.now() / 1000), spent: spentUtxos, redeemers: this.rewardRedeemers(decoded as unknown as DecodedTx) });
    for (const key of spent) this.utxos.delete(key);
    for (const o of outputs) this.utxos.set(`${hash}#${o.input.outputIndex.toString()}`, o);
    this.submitted.push({ hash, size });
    return Promise.resolve(hash);
  }
}
