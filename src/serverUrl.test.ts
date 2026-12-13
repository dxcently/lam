import { describe, expect, it } from "vitest";
import { originChanged, serverAddress } from "./serverUrl";

describe("a server address and the password it may carry", () => {
	it("has one origin per scheme, host and port", () => {
		expect(serverAddress("https://cal.example.com").origin).toBe("https://cal.example.com");
		// A path is not part of the origin, and a default port is not either.
		expect(serverAddress("https://cal.example.com/remote.php/dav").origin).toBe("https://cal.example.com");
		expect(serverAddress("https://cal.example.com:443/dav/").origin).toBe("https://cal.example.com");
		expect(serverAddress("https://CAL.Example.com").origin).toBe("https://cal.example.com");
	});

	it("keeps the credential when only the path moved", () => {
		expect(originChanged("https://cal.example.com", "https://cal.example.com/remote.php/dav")).toBe(false);
		expect(originChanged("https://cal.example.com/dav", "  https://cal.example.com  ")).toBe(false);
		expect(originChanged("", "")).toBe(false);
	});

	it("detaches the credential when the host, the port or the scheme moved", () => {
		// The half-typed address on the way to `.com` is another host entirely.
		expect(originChanged("https://cal.example.co", "https://cal.example.com")).toBe(true);
		expect(originChanged("https://cal.example.com", "https://cal.example.com:8443")).toBe(true);
		expect(originChanged("http://cal.example.com", "https://cal.example.com")).toBe(true);
		expect(originChanged("https://a.example.com", "https://b.example.com")).toBe(true);
		// A cleared or unreadable address is no origin either, so nothing is kept.
		expect(originChanged("https://cal.example.com", "")).toBe(true);
		expect(originChanged("https://cal.example.com", "cal.example.com")).toBe(true);
	});

	it("allows plain http to this machine only", () => {
		const local: [string, string][] = [
			["http://localhost:5232/", "http://localhost:5232"],
			["http://127.0.0.1:5232", "http://127.0.0.1:5232"],
			["http://[::1]:5232", "http://[::1]:5232"],
			["http://LOCALHOST", "http://localhost"],
		];
		for (const [url, origin] of local) {
			expect(serverAddress(url)).toEqual({ origin, refusal: "" });
		}
	});

	it("refuses plain http to a remote host", () => {
		const refused = serverAddress("http://cal.example.com/dav");
		expect(refused.refusal).toContain("unencrypted");
		// Its origin is still readable, so a move onto http:// is seen as a move.
		expect(refused.origin).toBe("http://cal.example.com");
	});

	it("refuses an address that is not a web address at all", () => {
		for (const url of ["cal.example.com", "https://", "://cal.example.com", "ftp://cal.example.com"]) {
			const address = serverAddress(url);
			expect(address.refusal).not.toBe("");
			expect(address.origin).toBe("");
		}
	});

	it("says nothing about an address nobody has typed yet", () => {
		expect(serverAddress("")).toEqual({ origin: "", refusal: "" });
		expect(serverAddress("   ")).toEqual({ origin: "", refusal: "" });
	});
});
