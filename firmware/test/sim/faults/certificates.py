"""Throwaway certificates for the test server: a good one and one from a stranger."""

import datetime

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

START, END = datetime.datetime(2026, 1, 1), datetime.datetime(2040, 1, 1)


def _certificate(name, issuer=None, issuer_key=None):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)  # quicker for the simulator to check
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer.subject if issuer else subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(START)
        .not_valid_after(END)
        .add_extension(x509.BasicConstraints(issuer is None, None), True)
    )
    if issuer:
        builder = builder.add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), False)
    return builder.sign(issuer_key or key, hashes.SHA256()), key


def make(folder):
    """Writes server.* and stranger.* and returns the root the board trusts."""
    pem = serialization.Encoding.PEM
    for file in ("server", "stranger"):
        root, root_key = _certificate("Simulator " + file)
        certificate, key = _certificate("sim.test", root, root_key)
        with open(f"{folder}/{file}.pem", "wb") as out:
            out.write(certificate.public_bytes(pem))
        with open(f"{folder}/{file}.key", "wb") as out:
            out.write(key.private_bytes(pem, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))
        if file == "server":
            trusted = root.public_bytes(pem).decode()
    return trusted
