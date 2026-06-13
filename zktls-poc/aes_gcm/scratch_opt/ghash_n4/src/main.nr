use ghash4::ghash;

global N: u32 = 160;

fn main(h: pub [u8; 16], blocks: [[u8; 16]; N]) -> pub [u8; 16] {
    ghash(h, blocks, N)
}
