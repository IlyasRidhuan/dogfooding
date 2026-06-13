use ghash::ghash;

global N: u32 = 160; // matches MAX_GHASH_BLOCKS (1 AAD + 158 ct + 1 len)

fn main(h: pub [u8; 16], blocks: [[u8; 16]; N]) -> pub [u8; 16] {
    ghash(h, blocks, N)
}
