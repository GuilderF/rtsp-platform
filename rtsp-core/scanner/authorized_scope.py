#!/usr/bin/env python3

import argparse
from ipaddress import IPv4Address, IPv4Network, collapse_addresses
from pathlib import Path
import sys
from urllib.parse import urlsplit


def load_scope(path):
    if not path.is_file():
        raise ValueError("Informe um arquivo regular de IPs ou CIDRs autorizados.")

    networks = []
    for number, raw in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
        line = raw.partition("#")[0].strip()
        if not line:
            continue
        _, separator, prefix = line.partition("/")
        try:
            if separator and (not prefix.isascii() or not prefix.isdecimal()):
                raise ValueError
            network = IPv4Network(line, strict=True)
            if network.prefixlen == 0:
                raise ValueError
        except ValueError:
            raise ValueError(f"IP ou CIDR IPv4 inválido na linha {number}.") from None
        networks.append(network)

    if not networks:
        raise ValueError("O arquivo deve conter pelo menos um IP ou CIDR IPv4 autorizado.")

    scope = list(collapse_addresses(networks))
    if scope[0].prefixlen == 0:
        raise ValueError("O escopo não pode cobrir todo o espaço IPv4.")
    return scope


def in_scope(value, networks):
    try:
        address = IPv4Address(value)
    except ValueError:
        return False
    return any(address in network for network in networks)


def main():
    parser = argparse.ArgumentParser(description="Valida o escopo local de redes autorizadas.")
    parser.add_argument("command", choices=("normalize", "filter-ips", "check-streams"))
    parser.add_argument("scope_file", type=Path)
    args = parser.parse_args()

    try:
        networks = load_scope(args.scope_file)
        if args.command == "normalize":
            for network in networks:
                print(network)
        elif args.command == "filter-ips":
            for raw in sys.stdin:
                address = raw.strip()
                if in_scope(address, networks):
                    print(address)
        else:
            for number, raw in enumerate(sys.stdin, 1):
                if not raw.strip():
                    continue
                try:
                    host = urlsplit(raw.strip()).hostname
                except ValueError:
                    host = None
                if not in_scope(host, networks):
                    raise ValueError(f"Stream fora do escopo na linha {number} do inventário da sessão.")
    except (OSError, ValueError) as error:
        parser.exit(2, f"Escopo autorizado: {error}\n")


if __name__ == "__main__":
    main()
